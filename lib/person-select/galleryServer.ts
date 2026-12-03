import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseAdmin } from "@/lib/supabase";
import { enforcePublicSelectionRateLimit, PublicSelectionRequestError } from "@/lib/select-gallery/publicSelection";
import { isRemoteJobUuid } from "@/lib/remote-jobs/requestValidation";
import { deliveryAccessSummary } from "./deliveryServer";
import { canViewGalleryPhoto, galleryPhotoDownloadScope, galleryPhotoOwnerIds, galleryPhotoStoragePath, galleryRetentionExtension, GALLERY_STAFF_NAME, isGalleryPublished, isGalleryUnassignedPhoto, personSelectGallerySettings, publicGalleryBrand, type GalleryDownloadScope, type GalleryPersonalGroup, type GalleryViewer, type PersonSelectGalleryScope } from "./gallery";
import { loadCurrentDeliveryPaths, loadGalleryBundleRows, loadGalleryDeliveryRow, loadGalleryDeliveryRows } from "./galleryDeliveryRepository";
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

export async function getGalleryContext(request: NextRequest, slug: string, action: "view" | "download" | "bundle") {
  const db = getSupabaseAdmin();
  const session = sessionFromRequest(request);
  const context = session?.role === "attendee" ? await getPublicSessionContext(request, slug, "gallery") : null;
  const event = context?.event ?? await findPersonSelectGalleryEvent(db, slug);
  if (!event) throw new PublicSelectionRequestError("행사 갤러리를 찾을 수 없어요.", 404);
  const person = context?.person ?? null;
  if (!person && (session?.role !== "staff" || session.eventId !== event.id || !matchesPersonSelectStaffPin(session, event.staff_pin_hash))) {
    throw new PublicSelectionRequestError("본인 확인이 필요합니다.", 401);
  }
  if (!isGalleryPublished(event)) throw new PublicSelectionRequestError("아직 행사 사진이 공개되지 않았어요.", 403);
  await enforcePublicSelectionRateLimit({
    db, request, token: `event-gallery:${event.id}:${person?.id ?? "staff"}`, action: `person-gallery-${action}`,
    limit: action === "download" ? 12 : 60,
    windowSeconds: action === "download" ? 300 : 60,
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

export async function loadGalleryPhotos(db: SupabaseClient, eventId: string, viewer: GalleryViewer, multiOwner: boolean) {
  const [personalRows, sharedRows, roster] = await Promise.all([
    loadGalleryDeliveryRows(db, eventId, viewer.role === "attendee" ? { scope: "mine", personId: viewer.personId } : { scope: "personal" }, multiOwner),
    loadGalleryDeliveryRows(db, eventId, { scope: "shared" }, multiOwner),
    viewer.role === "staff" ? readAllPersonSelectRows<Pick<PersonSelectPerson, "id" | "display_name" | "group_label">>((from, to) =>
      db.from("person_select_people").select("id,display_name,group_label").eq("event_id", eventId).order("id").range(from, to)) : [],
  ]);
  const personal = personalRows.filter((row) => canViewGalleryPhoto(row, viewer));
  const shared = sharedRows.filter((row) => canViewGalleryPhoto(row, viewer));
  const paths = await loadCurrentDeliveryPaths(db, [...personal, ...shared]);
  const previewPaths = new Map<string, string>();
  for (const [id, row] of paths) {
    const expectedPath = galleryPhotoStoragePath(eventId, id, row.version, "preview");
    if (row.storage_path_preview === expectedPath && row.storage_path_preview !== row.storage_path_original) previewPaths.set(id, row.storage_path_preview);
  }
  const urls = await signedImageUrls([...previewPaths.values()], 3600);
  const serialize = (row: (typeof personal)[number], coOwnerNames: string[] = []) => ({
    id: row.id,
    fileName: row.display_name,
    kind: row.delivery_kind,
    preview_url: urls.get(previewPaths.get(row.id) ?? "") ?? null,
    downloadable: galleryPhotoDownloadScope(row, viewer) !== null,
    isStaffLabel: row.is_staff_label === true,
    coOwnerNames,
  });
  const sharedPhotos = shared.map((row) => serialize(row));
  if (viewer.role === "attendee") {
    return {
      mine: personal.map((row) => serialize(row, (row.owners ?? []).flatMap((owner) =>
        owner.person_id !== viewer.personId && owner.person?.display_name ? [owner.person.display_name] : []))),
      shared: sharedPhotos,
    };
  }
  const groupsByPerson = new Map<string, GalleryPersonalGroup>(roster.map((person) => [person.id, {
    personId: person.id, displayName: person.display_name, hospitalName: person.group_label, photoIds: [],
  }]));
  const assigned = [];
  const unassigned = [];
  for (const row of personal) {
    if (isGalleryUnassignedPhoto(row)) {
      unassigned.push(serialize(row));
      continue;
    }
    assigned.push(serialize(row));
    for (const personId of galleryPhotoOwnerIds(row)) groupsByPerson.get(personId)?.photoIds.push(row.id);
  }
  const groups = [...groupsByPerson.values()].filter((group) => group.photoIds.length)
    .sort((a, b) => a.displayName.localeCompare(b.displayName, "ko") || (a.hospitalName ?? "").localeCompare(b.hospitalName ?? "", "ko"));
  return { mine: [], shared: sharedPhotos, staffPhotos: { personal: assigned, groups, unassigned } };
}

export type GalleryDownloadTarget = { scope: PersonSelectGalleryScope } | { deliveryId: string };

export function galleryDownloadTarget(params: URLSearchParams): GalleryDownloadTarget {
  const id = params.get("deliveryId");
  const scope = params.get("scope");
  if (id !== null && scope === null) {
    if (!isRemoteJobUuid(id)) throw new PublicSelectionRequestError("이 사진의 원본을 받을 수 없습니다.", 403);
    return { deliveryId: id };
  }
  if (id === null && (scope === "mine" || scope === "group")) return { scope };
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
  const items = await loadGalleryBundleRows(db, eventId, {
    scope: target.scope,
    personId: viewer.role === "attendee" ? viewer.personId : null,
    multiOwner,
  });
  return { scope: target.scope, items };
}
