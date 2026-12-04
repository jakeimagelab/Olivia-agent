import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseAdmin } from "@/lib/supabase";
import { enforcePublicSelectionRateLimit, PublicSelectionRequestError } from "@/lib/select-gallery/publicSelection";
import { isRemoteJobUuid } from "@/lib/remote-jobs/requestValidation";
import { deliveryAccessSummary } from "./deliveryServer";
import {
  canViewGalleryPhoto, compareGalleryFolderSortKeys, galleryPhotoDisplayKind, galleryPhotoDownloadScope, galleryPhotoFolderSortKey,
  galleryPhotoOwnerIds, galleryPhotoStoragePath, galleryRetentionExtension, GALLERY_STAFF_NAME, isGalleryPublished,
  isGalleryStaffOnlyPhoto, isGalleryUnassignedPhoto, personSelectGallerySettings, publicGalleryBrand, type GalleryDownloadScope, type GalleryPersonalGroup,
  type GalleryViewer,
} from "./gallery";
import { loadCurrentDeliveryPaths, loadGalleryBundleRows, loadGalleryDeliveryRow, loadGalleryDeliveryRows, type GalleryDeliveryRow } from "./galleryDeliveryRepository";
import { readAllPersonSelectRows } from "./paging";
import { getPublicSessionContext, signedImageUrls } from "./server";
import { matchesPersonSelectStaffPin, sessionFromRequest } from "./session";
import type { PersonSelectEvent, PersonSelectPerson } from "./types";

export async function findPersonSelectGalleryEvent(db: SupabaseClient, slug: string) {
  const { data, error } = await db.from("person_select_events").select("*").eq("slug", slug).maybeSingle();
  if (error) throw error;
  return data?.delivery_mode === "gallery" ? data as PersonSelectEvent : null;
}

export function galleryPublicEvent(event: PersonSelectEvent) {
  return { title: event.title, brand_settings: publicGalleryBrand(event.brand_settings, event.slug) };
}

export async function getGalleryContext(request: NextRequest, slug: string, action: "view" | "download" | "bundle" | "people" | "file") {
  const db = getSupabaseAdmin();
  const session = sessionFromRequest(request);
  const context = session?.role === "attendee" ? await getPublicSessionContext(request, slug, "gallery") : null;
  const event = context?.event ?? await findPersonSelectGalleryEvent(db, slug);
  if (!event) throw new PublicSelectionRequestError("행사 갤러리를 찾을 수 없어요.", 404);
  const person = context?.person ?? null;
  if (!person && (session?.role !== "staff" || session.eventId !== event.id || !matchesPersonSelectStaffPin(session, event.staff_pin_hash))) {
    throw new PublicSelectionRequestError("본인 확인이 필요합니다.", 401);
  }
  if (person && action === "people") throw new PublicSelectionRequestError("앨러간 직원만 사용할 수 있습니다.", 403);
  if (!isGalleryPublished(event)) throw new PublicSelectionRequestError("아직 행사 사진이 공개되지 않았어요.", 403);
  await enforcePublicSelectionRateLimit({
    db, request, token: `event-gallery:${event.id}:${person?.id ?? "staff"}`, action: `person-gallery-${action}`,
    limit: action === "file" ? 720 : action === "download" ? 12 : 60,
    windowSeconds: action === "download" || action === "file" ? 300 : 60,
    identityOnly: true,
  });
  const viewer: GalleryViewer = person ? { role: "attendee", personId: person.id } : {
    role: "staff",
    staffCanDownloadPersonal: personSelectGallerySettings(event.brand_settings, event.slug).staffCanDownloadPersonal,
  };
  return { db, event, person, viewer, displayName: person?.display_name ?? GALLERY_STAFF_NAME, multiOwner: event.staff_label_value !== undefined };
}

export function galleryDeliveryAccess(event: PersonSelectEvent, person: PersonSelectPerson | null, scope: GalleryDownloadScope, nowMs = Date.now()) {
  return deliveryAccessSummary({
    event,
    retentionDays: event.delivery_retention_days ?? 30,
    nowMs,
    owner: scope !== "mine" || !person ? event : {
      ...person,
      delivery_retention_extended_until: galleryRetentionExtension(event.delivery_retention_extended_until, person.delivery_retention_extended_until),
    },
  });
}

export function galleryOriginalUrlLifetime(event: PersonSelectEvent, person: PersonSelectPerson | null, scope: GalleryDownloadScope, nowMs = Date.now()) {
  const access = galleryDeliveryAccess(event, person, scope, nowMs);
  const seconds = access.expiresAt ? Math.min(600, Math.floor((Date.parse(access.expiresAt) - nowMs) / 1000)) : 0;
  if (!access.downloadAvailable || seconds < 1) {
    throw new PublicSelectionRequestError("원본 보관 기간이 끝났습니다. 포토클리닉에 요청해 주세요.", 403);
  }
  return seconds;
}

type GalleryRosterPerson = Pick<PersonSelectPerson, "id" | "display_name" | "group_label">;

function loadGalleryRoster(db: SupabaseClient, eventId: string, personId?: string) {
  return readAllPersonSelectRows<GalleryRosterPerson>((from, to) => {
    const query = db.from("person_select_people").select("id,display_name,group_label").eq("event_id", eventId);
    if (personId) query.eq("id", personId);
    return query.order("id").range(from, to);
  });
}

function groupGalleryPhotosByOwner(roster: readonly GalleryRosterPerson[], photos: readonly GalleryDeliveryRow[]) {
  const groups = new Map<string, GalleryPersonalGroup>(roster.map((person) => [person.id, {
    personId: person.id, displayName: person.display_name, hospitalName: person.group_label, photoIds: [],
  }]));
  for (const row of photos) {
    for (const personId of galleryPhotoOwnerIds(row)) groups.get(personId)?.photoIds.push(row.id);
  }
  return [...groups.values()].sort((a, b) => a.displayName.localeCompare(b.displayName, "ko")
    || (a.hospitalName ?? "").localeCompare(b.hospitalName ?? "", "ko"));
}

function orderGalleryPhotos(rows: readonly GalleryDeliveryRow[]) {
  return rows.map((photo) => ({ photo, path: galleryPhotoFolderSortKey(photo.display_name, photo.source_path) }))
    .sort((left, right) => compareGalleryFolderSortKeys(left.path, right.path) || left.photo.id.localeCompare(right.photo.id))
    .map(({ photo }) => photo);
}

async function galleryPhotoSerializer(db: SupabaseClient, eventId: string, eventSlug: string, viewer: GalleryViewer, photos: readonly GalleryDeliveryRow[]) {
  const paths = await loadCurrentDeliveryPaths(db, photos);
  const previewPaths = new Map<string, string>();
  for (const [id, row] of paths) {
    const expectedPath = galleryPhotoStoragePath(eventId, id, row.version, "preview");
    if (row.storage_path_preview === expectedPath && row.storage_path_preview !== row.storage_path_original) previewPaths.set(id, row.storage_path_preview);
  }
  const urls = await signedImageUrls([...previewPaths.values()], 3600);
  return (row: GalleryDeliveryRow, coOwnerNames: string[] = []) => ({
    id: row.id,
    fileName: row.display_name,
    kind: row.delivery_kind,
    displayKind: galleryPhotoDisplayKind(row.delivery_kind, row.source_path, row.display_name, eventSlug),
    preview_url: urls.get(previewPaths.get(row.id) ?? "") ?? null,
    downloadable: galleryPhotoDownloadScope(row, viewer) !== null,
    isStaffLabel: isGalleryStaffOnlyPhoto(row),
    coOwnerNames,
  });
}

export async function loadGalleryPhotos(db: SupabaseClient, eventId: string, viewer: GalleryViewer, multiOwner: boolean, eventSlug: string) {
  const [personalRows, sharedRows, roster] = await Promise.all([
    loadGalleryDeliveryRows(db, eventId, viewer.role === "attendee" ? { scope: "mine", personId: viewer.personId } : { scope: "personal" }, multiOwner),
    loadGalleryDeliveryRows(db, eventId, { scope: "shared" }, multiOwner),
    viewer.role === "staff" ? loadGalleryRoster(db, eventId) : [],
  ]);
  const personal = orderGalleryPhotos(personalRows.filter((row) => canViewGalleryPhoto(row, viewer)));
  const shared = orderGalleryPhotos(sharedRows.filter((row) => canViewGalleryPhoto(row, viewer)));
  const serialize = await galleryPhotoSerializer(db, eventId, eventSlug, viewer, [...personal, ...shared]);
  const sharedPhotos = shared.map((row) => serialize(row));
  if (viewer.role === "attendee") {
    return {
      mine: personal.map((row) => serialize(row, (row.owners ?? []).flatMap((owner) =>
        owner.person_id !== viewer.personId && owner.person?.display_name ? [owner.person.display_name] : []))),
      shared: sharedPhotos,
    };
  }
  const groups = groupGalleryPhotosByOwner(roster, personal).filter((group) => group.photoIds.length);
  const assigned = [];
  const unassigned = [];
  for (const row of personal) {
    if (isGalleryUnassignedPhoto(row)) {
      unassigned.push(serialize(row));
      continue;
    }
    assigned.push(serialize(row));
  }
  return { mine: [], shared: sharedPhotos, staffPhotos: {
    personal: assigned, groups, unassigned, canDownloadAll: viewer.staffCanDownloadPersonal === true,
  } };
}

type GalleryPeopleTarget = { q: string } | { personId: string };

function gallerySearchKey(value: string) {
  return value.replace(/\s+/gu, "").normalize("NFC").toLocaleLowerCase("ko-KR");
}

export async function loadStaffGalleryPeoplePhotos(
  db: SupabaseClient, eventId: string, viewer: GalleryViewer, target: GalleryPeopleTarget, multiOwner: boolean, eventSlug: string,
) {
  if (viewer.role !== "staff") throw new PublicSelectionRequestError("앨러간 직원만 사용할 수 있습니다.", 403);

  const personId = "personId" in target ? target.personId : undefined;
  const query = "q" in target ? gallerySearchKey(target.q) : "";
  if (!personId && !query) return { groups: [], photos: [] };
  const roster = await loadGalleryRoster(db, eventId, personId);
  const people = personId ? roster : roster.filter((person) => gallerySearchKey(person.display_name).includes(query)
    || gallerySearchKey(person.group_label ?? "").includes(query));
  if (!people.length) {
    if (personId) throw new PublicSelectionRequestError("이 행사의 참석자를 찾을 수 없어요.", 404);
    return { groups: [], photos: [] };
  }

  const personIds = people.map((person) => person.id);
  const matchedIds = new Set(personIds);
  const photosById = new Map<string, GalleryDeliveryRow>();
  // Keep the PostgREST URL short for searches that match a large part of the roster.
  for (let start = 0; start < personIds.length; start += 50) {
    const rows = await loadGalleryDeliveryRows(db, eventId, { scope: "owners", personIds: personIds.slice(start, start + 50) }, multiOwner);
    for (const row of rows) {
      if (canViewGalleryPhoto(row, viewer) && galleryPhotoOwnerIds(row).some((id) => matchedIds.has(id))) photosById.set(row.id, row);
    }
  }
  const photos = orderGalleryPhotos([...photosById.values()]);
  const serialize = await galleryPhotoSerializer(db, eventId, eventSlug, viewer, photos);
  return { groups: groupGalleryPhotosByOwner(people, photos), photos: photos.map((row) => serialize(row)) };
}

export type GalleryDownloadTarget = { scope: GalleryDownloadScope } | { deliveryId: string };

export function galleryDownloadTarget(params: URLSearchParams): GalleryDownloadTarget {
  const id = params.get("deliveryId");
  const scope = params.get("scope");
  if (id !== null && scope === null) {
    if (!isRemoteJobUuid(id)) throw new PublicSelectionRequestError("이 사진의 원본을 받을 수 없습니다.", 403);
    return { deliveryId: id };
  }
  if (id === null && (scope === "mine" || scope === "group" || scope === "staff")) return { scope };
  throw new PublicSelectionRequestError("받을 사진을 선택해 주세요.", 400);
}

export async function loadGalleryDownloadSelection(db: SupabaseClient, eventId: string, viewer: GalleryViewer, target: GalleryDownloadTarget, multiOwner: boolean) {
  if ("deliveryId" in target) {
    const item = await loadGalleryDeliveryRow(db, eventId, target.deliveryId, multiOwner);
    const scope = item ? galleryPhotoDownloadScope(item, viewer) : null;
    if (!item || !scope) {
      throw new PublicSelectionRequestError("이 사진의 원본을 받을 수 없습니다.", 403);
    }
    return { scope, items: [item] };
  }
  if (target.scope === "mine" && viewer.role === "staff") {
    throw new PublicSelectionRequestError("이 사진의 원본을 받을 수 없습니다.", 403);
  }
  if (target.scope === "staff" && (viewer.role !== "staff" || viewer.staffCanDownloadPersonal !== true)) {
    throw new PublicSelectionRequestError("직원 전체 원본 다운로드 권한이 없습니다.", 403);
  }
  const items = await loadGalleryBundleRows(db, eventId, {
    scope: target.scope,
    personId: viewer.role === "attendee" ? viewer.personId : null,
    multiOwner,
    staffCanDownloadPersonal: viewer.role === "staff" && viewer.staffCanDownloadPersonal,
  });
  return { scope: target.scope, items };
}
