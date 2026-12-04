import type { SupabaseClient } from "@supabase/supabase-js";
import { PERSON_SELECT_BUCKET, signedImageUrls } from "./server";
import { deliveryExpiresAt, isDeliveryExpired, resolvePersonSelectDeliveryDownloadMode } from "./deliveries";
import { galleryPhotoStoragePath, isGalleryPublished, type GalleryOwnerRow, type PersonSelectDeliveryKind } from "./gallery";
import { galleryOwnershipFields, loadCurrentDeliveryPaths, type DeliveryFileReference } from "./galleryDeliveryRepository";
import { DeliveryNasDownloadUnavailableError } from "./deliveryNasDownload";
import { readAllPersonSelectRows } from "./paging";
import type { PersonSelectEvent } from "./types";

export type DeliveryOwnerState = {
  delivery_state?: string | null;
  delivery_approved_at?: string | null;
  delivery_downloaded_at?: string | null;
  delivery_files_purged_at?: string | null;
  delivery_retention_extended_until?: string | null;
};

type DeliveryRow = {
  id: string;
  event_id: string;
  person_id: string | null;
  group_label: string | null;
  display_name: string;
  sort_order: number;
  current_version: number;
  status: "pending" | "revision_requested" | "revised" | "approved";
  customer_memo: string;
  linked_image_id: string | null;
  link_method: string | null;
  updated_at: string;
  delivery_kind?: PersonSelectDeliveryKind | null;
  source_path?: string | null;
  is_staff_label?: boolean;
  owners?: GalleryOwnerRow[];
};

type ReviewDeliveryScope = { eventId: string; personId?: string | null; reviewOnly?: boolean };

type DeliveryVersionRow = {
  delivery_id: string;
  version: number;
  storage_path_original: string | null;
  storage_path_preview: string;
  size: number;
  width: number | null;
  height: number | null;
  exif_datetime: string | null;
  uploaded_at: string;
  customer_memo_snapshot: string;
};

export async function loadDeliveryItems(
  db: SupabaseClient,
  scope: ReviewDeliveryScope,
  options?: { includeVersions?: boolean },
) {
  let deliveryQuery = db.from("person_select_deliveries")
    .select("id,event_id,person_id,group_label,display_name,sort_order,current_version,status,customer_memo,linked_image_id,link_method,updated_at")
    .eq("event_id", scope.eventId)
    .order("sort_order")
    .order("id");
  deliveryQuery = scope.personId ? deliveryQuery.eq("person_id", scope.personId) : deliveryQuery.is("person_id", null);
  if (scope.reviewOnly) deliveryQuery = deliveryQuery.is("delivery_kind", null);
  const { data: deliveryData, error: deliveryError } = await deliveryQuery;
  if (deliveryError) throw deliveryError;
  const deliveries = (deliveryData ?? []) as DeliveryRow[];
  if (!deliveries.length) return [];

  const { data: versionData, error: versionError } = await db.from("person_select_delivery_versions")
    .select("delivery_id,version,storage_path_original,storage_path_preview,size,width,height,exif_datetime,uploaded_at,customer_memo_snapshot")
    .in("delivery_id", deliveries.map((delivery) => delivery.id))
    .order("version", { ascending: false });
  if (versionError) throw versionError;
  const versions = (versionData ?? []) as DeliveryVersionRow[];
  const currentPreviewPaths = deliveries.flatMap((delivery) => {
    const version = versions.find((item) => item.delivery_id === delivery.id && item.version === delivery.current_version);
    return version?.storage_path_preview ? [version.storage_path_preview] : [];
  });
  const previewUrls = await signedImageUrls(currentPreviewPaths, 3_600);

  return deliveries.map((delivery) => {
    const itemVersions = versions.filter((version) => version.delivery_id === delivery.id);
    const current = itemVersions.find((version) => version.version === delivery.current_version) ?? null;
    return {
      ...delivery,
      preview_url: current ? previewUrls.get(current.storage_path_preview) ?? "" : "",
      width: current?.width ?? null,
      height: current?.height ?? null,
      size: current?.size ?? 0,
      uploaded_at: current?.uploaded_at ?? null,
      versions: options?.includeVersions ? itemVersions.map((version) => ({
        version: version.version,
        uploaded_at: version.uploaded_at,
        customer_memo_snapshot: version.customer_memo_snapshot,
      })) : undefined,
    };
  });
}

export async function loadAdminDeliveryItems(db: SupabaseClient, eventId: string, deliveryMode?: PersonSelectEvent["delivery_mode"], multiOwner = false) {
  const fields = "id,event_id,person_id,group_label,display_name,sort_order,current_version,status,customer_memo,linked_image_id,link_method,updated_at";
  const query = db.from("person_select_deliveries").select(fields).eq("event_id", eventId);
  if (deliveryMode === "review") query.is("delivery_kind", null);
  if (deliveryMode === "gallery") {
    const deliveries = await readAllPersonSelectRows<DeliveryRow>((from, to) => db.from("person_select_deliveries")
      .select<string, DeliveryRow>(`${fields},delivery_kind${multiOwner ? `,${galleryOwnershipFields}` : ""}`)
      .eq("event_id", eventId).not("delivery_kind", "is", null)
      .order("sort_order").order("id").range(from, to));
    const paths = await loadCurrentDeliveryPaths(db, deliveries);
    const urls = await signedImageUrls([...paths.values()].map((version) => version.storage_path_preview));
    return deliveries.map((delivery) => ({
      ...delivery, preview_url: urls.get(paths.get(delivery.id)?.storage_path_preview ?? "") ?? "", versions: [],
    }));
  }
  const { data, error } = await query.order("sort_order").order("id");
  if (error && /person_select_deliveries|schema cache|does not exist/i.test(`${error.message} ${error.code ?? ""}`)) return [];
  if (error) throw error;
  const deliveries = (data ?? []) as DeliveryRow[];
  if (!deliveries.length) return [];
  const { data: versionData, error: versionError } = await db.from("person_select_delivery_versions")
    .select("delivery_id,version,storage_path_original,storage_path_preview,size,width,height,exif_datetime,uploaded_at,customer_memo_snapshot")
    .in("delivery_id", deliveries.map((delivery) => delivery.id))
    .order("version", { ascending: false });
  if (versionError) throw versionError;
  const versions = (versionData ?? []) as DeliveryVersionRow[];
  const currentPaths = deliveries.flatMap((delivery) => {
    const version = versions.find((item) => item.delivery_id === delivery.id && item.version === delivery.current_version);
    return version?.storage_path_preview ? [version.storage_path_preview] : [];
  });
  const urls = await signedImageUrls(currentPaths, 3_600);
  return deliveries.map((delivery) => {
    const itemVersions = versions.filter((version) => version.delivery_id === delivery.id);
    const current = itemVersions.find((version) => version.version === delivery.current_version) ?? null;
    return {
      ...delivery,
      preview_url: current ? urls.get(current.storage_path_preview) ?? "" : "",
      versions: itemVersions.map((version) => ({
        version: version.version,
        uploaded_at: version.uploaded_at,
        customer_memo_snapshot: version.customer_memo_snapshot,
      })),
    };
  });
}

export function deliveryAccessSummary(input: {
  owner: DeliveryOwnerState;
  retentionDays: number;
  event?: Pick<PersonSelectEvent, "delivery_mode" | "delivery_published_at">;
  nowMs?: number;
}) {
  const gallery = input.event?.delivery_mode === "gallery";
  const publishedAt = input.event?.delivery_published_at;
  const retention = {
    approvedAt: gallery ? publishedAt : input.owner.delivery_approved_at,
    retentionDays: input.retentionDays,
    extendedUntil: input.owner.delivery_retention_extended_until,
  };
  const expiresAt = deliveryExpiresAt(retention);
  const expired = isDeliveryExpired(retention, input.nowMs);
  return {
    state: input.owner.delivery_state ?? "none",
    approvedAt: input.owner.delivery_approved_at ?? null,
    downloadedAt: input.owner.delivery_downloaded_at ?? null,
    filesPurgedAt: input.owner.delivery_files_purged_at ?? null,
    expiresAt,
    expired: expired || Boolean(input.owner.delivery_files_purged_at),
    downloadAvailable: (gallery ? isGalleryPublished(input.event!, input.nowMs) : input.owner.delivery_state === "approved")
      && !expired
      && !input.owner.delivery_files_purged_at,
  };
}

export function deliveryDownloadSummary(photoCount: number) {
  return {
    mode: resolvePersonSelectDeliveryDownloadMode(photoCount),
    photoCount,
  };
}

export async function loadGalleryStorageOriginals(
  db: SupabaseClient,
  eventId: string,
  items: readonly DeliveryFileReference[],
) {
  const paths = await loadCurrentDeliveryPaths(db, items);
  return items.map((item) => {
    const storagePath = paths.get(item.id)?.storage_path_original;
    if (storagePath !== galleryPhotoStoragePath(eventId, item.id, item.current_version, "original")) {
      throw new DeliveryNasDownloadUnavailableError("원본을 NAS에서 준비해야 합니다.");
    }
    return { item, storagePath };
  });
}

export async function createDeliveryDownloadUrls(
  db: SupabaseClient,
  scope: ReviewDeliveryScope | { eventId: string; items: readonly DeliveryFileReference[]; expiresIn: number; forArchive?: boolean },
) {
  if ("items" in scope) {
    const originals = await loadGalleryStorageOriginals(db, scope.eventId, scope.items);
    if (scope.forArchive) {
      const urls = await signedImageUrls(originals.map(({ storagePath }) => storagePath), scope.expiresIn);
      return originals.map(({ item, storagePath }) => {
        const url = urls.get(storagePath);
        if (!url) throw new Error(`${item.display_name} 원본을 준비하지 못했습니다.`);
        return { id: item.id, fileName: item.display_name, url };
      });
    }
    const bucket = db.storage.from(PERSON_SELECT_BUCKET);
    const files: Array<{ id: string; fileName: string; url: string }> = [];
    for (const { item, storagePath } of originals) {
      const { data, error } = await bucket.createSignedUrl(storagePath, scope.expiresIn, { download: item.display_name });
      if (error) throw error;
      files.push({ id: item.id, fileName: item.display_name, url: data.signedUrl });
    }
    return files;
  }
  const items = await loadDeliveryItems(db, scope);
  if (!items.length) return [];
  const { data: versions, error } = await db.from("person_select_delivery_versions")
    .select("delivery_id,version,storage_path_original")
    .in("delivery_id", items.map((item) => item.id));
  if (error) throw error;
  const currentPaths = new Map((versions ?? []).flatMap((version) => version.storage_path_original
    ? [[`${version.delivery_id}:${version.version}`, version.storage_path_original] as const]
    : []));
  const bucket = db.storage.from(PERSON_SELECT_BUCKET);
  const output: Array<{ id: string; fileName: string; url: string }> = [];
  for (const item of items) {
    const storagePath = currentPaths.get(`${item.id}:${item.current_version}`);
    if (!storagePath) throw new Error(`${item.display_name} 원본은 NAS 전달로 준비해야 합니다.`);
    const { data, error: signError } = await bucket.createSignedUrl(storagePath, 600, { download: item.display_name });
    if (signError) throw signError;
    output.push({ id: item.id, fileName: item.display_name, url: data.signedUrl });
  }
  return output;
}
