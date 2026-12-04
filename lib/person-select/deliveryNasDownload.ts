import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

import { PERSON_SELECT_DOWNLOAD_BUCKET } from "@/lib/person-select/downloads";
import { loadGalleryBundleRows, type GalleryBundleSelection } from "@/lib/person-select/galleryDeliveryRepository";
import { getConfiguredWorkerId } from "@/lib/remoteWorkerAuth";

type DeliveryDownloadScope = {
  eventId: string;
  personId?: string | null;
  title: string;
  reviewOnly?: boolean;
  gallery?: Omit<GalleryBundleSelection, "personId"> & { watermarkLogoPath?: string };
};

type RemoteJobRow = {
  id: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED";
  payload: Record<string, unknown> | null;
  progress: { current?: number; total?: number; message?: string } | null;
  result: Record<string, unknown> | null;
  error: string | null;
  created_at?: string;
};

export class DeliveryNasDownloadUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeliveryNasDownloadUnavailableError";
  }
}

function scopeKey(scope: DeliveryDownloadScope) {
  if (scope.gallery) return `${scope.eventId}:gallery:${scope.personId ?? scope.gallery.scope}:${scope.gallery.deliveryId ?? "all"}`;
  return scope.personId ? `${scope.eventId}:person:${scope.personId}` : `${scope.eventId}:shared`;
}

function safeDownloadName(value: string, gallery: boolean) {
  const next = value.normalize("NFC").replace(/[\\/:*?"<>|]/gu, "_").trim();
  const label = gallery ? "행사사진" : "보정본";
  return `${next || label}_${label}.zip`;
}

export function galleryDeliveryArchiveOwnerPrefix(eventId: string, personId?: string | null) {
  return `deliveries/${eventId}/gallery/${personId ?? "group"}`;
}

export function galleryDeliveryArchivePrefix(eventId: string, personId?: string | null, deliveryId?: string, staffBundle = false) {
  return `${galleryDeliveryArchiveOwnerPrefix(eventId, personId)}/${deliveryId ?? (staffBundle ? "staff" : "all")}`;
}

export function deliveryFilesFingerprint(rows: readonly { id: string; current_version: number }[], watermarkLogoPath?: string) {
  const hash = createHash("sha256").update(rows.map((row) => `${row.id}:${row.current_version}`).sort().join("|"));
  if (watermarkLogoPath) hash.update(`|download-watermark-2:${watermarkLogoPath}`);
  return hash.digest("hex").slice(0, 32);
}

export async function deliveryBundleFingerprint(db: SupabaseClient, scope: DeliveryDownloadScope) {
  const rows = await (async () => {
    if (scope.gallery) return loadGalleryBundleRows(db, scope.eventId, { ...scope.gallery, personId: scope.personId });
    let query = db.from("person_select_deliveries").select("id,current_version").eq("event_id", scope.eventId);
    query = scope.personId ? query.eq("person_id", scope.personId) : query.is("person_id", null);
    if (scope.reviewOnly) query = query.is("delivery_kind", null);
    const { data, error } = await query.order("id");
    if (error) throw error;
    return data ?? [];
  })();
  if (!rows.length) throw new Error("전달할 보정본이 없습니다.");
  return {
    photoCount: rows.length,
    fingerprint: deliveryFilesFingerprint(rows, scope.gallery?.watermarkLogoPath),
  };
}

function publicJob(job: RemoteJobRow, download?: { url: string; fileName: string }) {
  return {
    id: job.id,
    status: job.status,
    progress: job.progress ?? null,
    ...(download ? { downloadUrl: download.url, fileName: download.fileName } : {}),
    ...(job.error ? { error: job.error } : {}),
  };
}

export async function createDeliveryNasDownloadJob(db: SupabaseClient, scope: DeliveryDownloadScope) {
  const action = scope.gallery ? "PERSON_SELECT_GALLERY_DOWNLOAD" : "PERSON_SELECT_DELIVERY_DOWNLOAD";
  const workerId = getConfiguredWorkerId();
  const { data: worker, error: workerError } = await db.from("remote_workers")
    .select("last_seen_at").eq("worker_id", workerId).maybeSingle();
  if (workerError) throw new DeliveryNasDownloadUnavailableError("Mac Studio 연결 상태를 확인하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  const lastSeenAt = worker?.last_seen_at ? new Date(worker.last_seen_at).getTime() : Number.NaN;
  if (!Number.isFinite(lastSeenAt) || Date.now() - lastSeenAt > 2 * 60 * 1_000) {
    throw new DeliveryNasDownloadUnavailableError("Mac Studio가 꺼져 있어 NAS 보정본을 준비할 수 없습니다. 포토클리닉에 요청해 주세요.");
  }
  const { fingerprint, photoCount } = await deliveryBundleFingerprint(db, scope);
  const key = scopeKey(scope);
  const base = db.from("remote_jobs")
    .select("id,status,payload,progress,result,error,created_at")
    .eq("action", action)
    .eq("payload->>scope_key", key)
    .eq("payload->>fingerprint", fingerprint)
    .order("created_at", { ascending: false });
  const { data: active } = await base.in("status", ["QUEUED", "RUNNING"]).limit(1).maybeSingle();
  if (active) return publicJob(active as RemoteJobRow);
  const { data: recent } = await db.from("remote_jobs")
    .select("id,status,payload,progress,result,error,created_at")
    .eq("action", action)
    .eq("payload->>scope_key", key)
    .eq("payload->>fingerprint", fingerprint)
    .eq("status", "COMPLETED")
    .gte("created_at", new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString())
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (recent && typeof (recent.result as Record<string, unknown> | null)?.storagePath === "string") {
    return publicJob(recent as RemoteJobRow);
  }
  const payload = {
    event_id: scope.eventId,
    ...(scope.personId ? { person_id: scope.personId } : {}),
    ...(scope.gallery ? { gallery_scope: scope.gallery.scope, ...(scope.gallery.deliveryId ? { delivery_id: scope.gallery.deliveryId } : {}) } : {}),
    scope_key: key,
    fingerprint,
    photo_count: photoCount,
  };
  const { data, error } = await db.from("remote_jobs").insert({
    action,
    payload,
    target_worker: workerId,
    status: "QUEUED",
  }).select("id,status,payload,progress,result,error,created_at").single();
  if (error || !data) throw error ?? new Error("NAS 다운로드 작업을 만들지 못했습니다.");
  return publicJob(data as RemoteJobRow);
}

export async function readDeliveryNasDownloadJob(
  db: SupabaseClient,
  scope: DeliveryDownloadScope,
  jobId: string,
  expiresIn = 600,
) {
  const { data, error } = await db.from("remote_jobs")
    .select("id,status,payload,progress,result,error,created_at")
    .eq("id", jobId)
    .eq("action", scope.gallery ? "PERSON_SELECT_GALLERY_DOWNLOAD" : "PERSON_SELECT_DELIVERY_DOWNLOAD")
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("다운로드 작업을 찾지 못했습니다.");
  const job = data as RemoteJobRow;
  if (job.payload?.scope_key !== scopeKey(scope) || job.payload?.event_id !== scope.eventId) {
    throw new Error("이 다운로드 작업을 볼 권한이 없습니다.");
  }
  if (job.status !== "COMPLETED") return publicJob(job);
  const storagePath = typeof job.result?.storagePath === "string" ? job.result.storagePath : "";
  if (!storagePath) throw new Error("완료된 ZIP 파일 경로가 없습니다.");
  if (scope.gallery) {
    const { fingerprint } = await deliveryBundleFingerprint(db, scope);
    const expectedPath = `${galleryDeliveryArchivePrefix(scope.eventId, scope.personId, scope.gallery.deliveryId, scope.gallery.scope === "staff")}/${fingerprint}.zip`;
    if (job.payload?.fingerprint !== fingerprint || storagePath !== expectedPath) {
      throw new DeliveryNasDownloadUnavailableError("갤러리 사진이 변경되었습니다. 다시 다운로드해 주세요.");
    }
  }
  const fileName = safeDownloadName(scope.title, Boolean(scope.gallery));
  const { data: signed, error: signError } = await db.storage.from(PERSON_SELECT_DOWNLOAD_BUCKET)
    .createSignedUrl(storagePath, expiresIn, { download: fileName });
  if (signError) throw signError;
  return publicJob(job, { url: signed.signedUrl, fileName });
}
