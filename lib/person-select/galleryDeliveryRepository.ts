import type { SupabaseClient } from "@supabase/supabase-js";
import { galleryPhotoDownloadScope, isGalleryStaffOnlyPhoto, PERSON_SELECT_GALLERY_KINDS, PERSON_SELECT_GALLERY_PERSONAL_KINDS, PERSON_SELECT_GALLERY_SHARED_KINDS, type GalleryDownloadScope, type GalleryOwnerRow, type GalleryViewer, type PersonSelectDeliveryKind } from "./gallery";
import { readAllPersonSelectRows } from "./paging";

export type GalleryDeliveryRow = {
  id: string;
  person_id: string | null;
  delivery_kind: PersonSelectDeliveryKind;
  display_name: string;
  group_label: string | null;
  current_version: number;
  source_path?: string | null;
  is_staff_label?: boolean;
  owners?: GalleryOwnerRow[];
};

const galleryDeliveryFields = "id,person_id,delivery_kind,display_name,group_label,current_version";
export const galleryOwnershipFields = "source_path,is_staff_label,owners:person_select_delivery_owners(person_id,person:person_select_people(display_name))";
export type GalleryDeliverySelection = { scope: "mine"; personId: string; includeSpeaker?: boolean }
  | { scope: "owners"; personIds: readonly string[] }
  | { scope: "group" | "shared" | "personal" };
export type GalleryBundleSelection = { scope: GalleryDownloadScope; personId?: string | null; deliveryId?: string; multiOwner?: boolean; staffCanDownloadPersonal?: boolean };

export async function loadGalleryDeliveryRows(db: SupabaseClient, eventId: string, selection: GalleryDeliverySelection, multiOwner = false) {
  return readAllPersonSelectRows<GalleryDeliveryRow>((from, to) => {
    const fields = multiOwner ? `${galleryDeliveryFields},${galleryOwnershipFields}` : galleryDeliveryFields;
    const filtersOwners = selection.scope === "mine" || selection.scope === "owners";
    const query = db.from("person_select_deliveries")
      .select<string, GalleryDeliveryRow>(multiOwner && filtersOwners ? `${fields},viewer_assignment:person_select_delivery_owners()` : fields)
      .eq("event_id", eventId);
    if (selection.scope === "mine") {
      query.in("delivery_kind", selection.includeSpeaker ? [...PERSON_SELECT_GALLERY_PERSONAL_KINDS, "speaker"] : PERSON_SELECT_GALLERY_PERSONAL_KINDS);
      if (multiOwner) {
        query.eq("viewer_assignment.person_id", selection.personId)
          .or(`viewer_assignment.not.is.null,and(source_path.is.null,person_id.eq.${selection.personId})`);
      } else query.eq("person_id", selection.personId);
    } else if (selection.scope === "owners") {
      query.in("delivery_kind", PERSON_SELECT_GALLERY_KINDS);
      if (multiOwner) {
        query.in("viewer_assignment.person_id", selection.personIds)
          .or(`viewer_assignment.not.is.null,and(source_path.is.null,person_id.in.(${selection.personIds.join(",")}))`);
      } else query.in("person_id", selection.personIds);
    } else if (selection.scope === "personal") {
      query.in("delivery_kind", PERSON_SELECT_GALLERY_PERSONAL_KINDS);
    } else {
      if (!multiOwner) query.is("person_id", null);
      if (selection.scope === "group") query.eq("delivery_kind", "group");
      else query.in("delivery_kind", PERSON_SELECT_GALLERY_SHARED_KINDS);
    }
    return query.order("sort_order").order("id").range(from, to);
  });
}

export async function loadGalleryDeliveryRow(db: SupabaseClient, eventId: string, deliveryId: string, multiOwner = false) {
  const fields = multiOwner ? `${galleryDeliveryFields},${galleryOwnershipFields}` : galleryDeliveryFields;
  const { data, error } = await db.from("person_select_deliveries").select<string, GalleryDeliveryRow>(fields)
    .eq("event_id", eventId).eq("id", deliveryId).maybeSingle();
  if (error) throw error;
  return data;
}

export async function loadGalleryBundleRows(
  db: SupabaseClient,
  eventId: string,
  selection: GalleryBundleSelection,
) {
  if (selection.scope === "mine" && !selection.personId) return [];
  if (selection.scope === "staff" && !selection.multiOwner) return [];
  const viewer: GalleryViewer = selection.scope === "mine"
    ? { role: "attendee", personId: selection.personId! }
    : { role: "staff", staffCanDownloadPersonal: selection.staffCanDownloadPersonal };
  if (selection.scope === "staff" && !selection.deliveryId) {
    if (selection.staffCanDownloadPersonal !== true) return [];
    const [personal, shared] = await Promise.all([
      loadGalleryDeliveryRows(db, eventId, { scope: "personal" }, selection.multiOwner),
      loadGalleryDeliveryRows(db, eventId, { scope: "shared" }, selection.multiOwner),
    ]);
    return [...personal, ...shared].filter((row) => galleryPhotoDownloadScope(row, viewer) !== null);
  }
  const rows = selection.deliveryId
    ? [await loadGalleryDeliveryRow(db, eventId, selection.deliveryId, selection.multiOwner)]
    : await loadGalleryDeliveryRows(db, eventId, selection.scope === "mine"
      ? { scope: "mine", personId: selection.personId! } : { scope: "group" }, selection.multiOwner);
  // The group archive is shared by attendees and staff. Staff-only photos belong in the staff archive.
  const sharedGroupArchive = selection.scope === "group" && !selection.deliveryId;
  return rows.filter((row): row is GalleryDeliveryRow => Boolean(row
    && (!sharedGroupArchive || !isGalleryStaffOnlyPhoto(row))
    && galleryPhotoDownloadScope(row, viewer) === selection.scope));
}

export type DeliveryFileReference = Pick<GalleryDeliveryRow, "id" | "current_version" | "display_name">;
type CurrentDeliveryPaths = {
  delivery_id: string;
  version: number;
  storage_path_original: string | null;
  storage_path_preview: string;
};

export async function loadCurrentDeliveryPaths(db: SupabaseClient, items: readonly DeliveryFileReference[]) {
  const current = new Map<string, CurrentDeliveryPaths>();
  const versions = new Map(items.map((item) => [item.id, item.current_version]));
  for (let offset = 0; offset < items.length; offset += 150) {
    const ids = items.slice(offset, offset + 150).map((item) => item.id);
    const paths = await readAllPersonSelectRows<CurrentDeliveryPaths>((from, to) => db.from("person_select_delivery_versions")
      .select("delivery_id,version,storage_path_original,storage_path_preview")
      .in("delivery_id", ids).order("delivery_id").order("version").range(from, to));
    for (const row of paths) if (versions.get(row.delivery_id) === row.version) current.set(row.delivery_id, row);
  }
  return current;
}
