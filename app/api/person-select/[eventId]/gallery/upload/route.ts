import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { isAdminSession } from "@/lib/passkey";
import { galleryPhotoStoragePath } from "@/lib/person-select/gallery";
import { classifyGalleryPhotoLabel, galleryImportItemSignature, galleryRosterNameIndex, inspectGalleryJpeg, normalizeGallerySourcePath, planGalleryImportItem, type GalleryRosterPerson } from "@/lib/person-select/galleryClassify";
import { readAllPersonSelectRows } from "@/lib/person-select/paging";
import { ensurePersonSelectBucket, PERSON_SELECT_BUCKET } from "@/lib/person-select/server";
import { isRemoteJobUuid } from "@/lib/remote-jobs/requestValidation";
import { getSupabaseAdmin } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = ["icn1"];

type UploadFile = { id: string; sourcePath: string; size: number; classification: string };
type RouteContext = { params: Promise<{ eventId: string }> };

async function loadPeople(db: SupabaseClient, eventId: string): Promise<GalleryRosterPerson[]> {
  const rows = await readAllPersonSelectRows((from, to) => db.from("person_select_people")
    .select("id,display_name").eq("event_id", eventId).order("id").range(from, to));
  return rows.map((person) => ({ id: person.id, displayName: person.display_name }));
}

function uploadError(message: string, status: number) {
  return Response.json({ ok: false, error: message }, { status });
}

function readFiles(body: unknown): UploadFile[] {
  if (!Array.isArray(body) || body.length === 0 || body.length > 4) throw new Error("올릴 사진 목록을 확인해 주세요.");
  const files = body.map((item) => {
    if (!item || !isRemoteJobUuid(item.id) || typeof item.sourcePath !== "string"
      || !Number.isSafeInteger(item.size) || item.size < 1
      || typeof item.classification !== "string" || item.classification.length > 8_000) {
      throw new Error("올릴 사진 정보를 확인해 주세요.");
    }
    return { id: item.id, sourcePath: normalizeGallerySourcePath(item.sourcePath), size: item.size, classification: item.classification };
  });
  if (new Set(files.map((file) => file.id)).size !== files.length || new Set(files.map((file) => file.sourcePath)).size !== files.length) {
    throw new Error("같은 경로의 사진이 여러 번 선택되었습니다.");
  }
  return files;
}

async function withGallery(request: NextRequest, { params }: RouteContext, handle: (db: SupabaseClient, eventId: string, staffLabel: string) => Promise<Response>) {
  if (!isAdminSession(request)) return uploadError("관리자 로그인이 필요합니다.", 401);
  const { eventId } = await params;
  const db = getSupabaseAdmin();
  try {
    const { data: event, error } = await db.from("person_select_events").select("*").eq("id", eventId).maybeSingle();
    if (error) throw error;
    if (event?.delivery_mode !== "gallery") return uploadError("행사 갤러리 모드를 먼저 선택해 주세요.", 404);
    if (typeof event.staff_label_value !== "string") return uploadError("행사 갤러리 V2 마이그레이션을 먼저 적용해 주세요.", 409);
    return await handle(db, eventId, event.staff_label_value);
  } catch (error) {
    console.error("[person-select] gallery folder upload", error);
    return uploadError("사진 올리기를 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.", 500);
  }
}

export async function GET(request: NextRequest, context: RouteContext) {
  return withGallery(request, context, async (db, eventId, staffLabel) =>
    Response.json({ ok: true, staffLabel, people: await loadPeople(db, eventId) }, { headers: { "Cache-Control": "private, no-store" } }));
}

async function uploadBatch(
  request: NextRequest,
  context: RouteContext,
  action: (
    db: SupabaseClient, eventId: string, staffLabel: string,
    files: UploadFile[], existing: ReadonlyMap<string, string>,
  ) => Promise<unknown[]>,
) {
  return withGallery(request, context, async (db, eventId, staffLabel) => {
    let files: UploadFile[];
    try {
      const body = await request.json();
      files = readFiles(body?.files);
    } catch (error) {
      return uploadError(error instanceof Error ? error.message : "사진 목록을 확인해 주세요.", 400);
    }
    const { data, error } = await db.from("person_select_deliveries").select("id,source_path")
      .eq("event_id", eventId).in("source_path", files.map((file) => file.sourcePath));
    if (error) throw error;
    const existing = new Map((data ?? []).map((item) => [item.source_path, item.id]));
    return Response.json({ ok: true, results: await action(db, eventId, staffLabel, files, existing) },
      { headers: { "Cache-Control": "private, no-store" } });
  });
}

export async function POST(request: NextRequest, context: RouteContext) {
  return uploadBatch(request, context, async (db, eventId, _staffLabel, files, existing) => {
    if (files.some((file) => !existing.has(file.sourcePath))) await ensurePersonSelectBucket();
    const bucket = db.storage.from(PERSON_SELECT_BUCKET);
    return Promise.all(files.map(async (file) => {
      if (existing.has(file.sourcePath)) return { id: file.id, status: "existing" };
      const storagePath = galleryPhotoStoragePath(eventId, file.id, 1, "original");
      const { data: original } = await bucket.exists(storagePath);
      if (original) return { id: file.id, status: "ready" };
      const { data, error } = await bucket.createSignedUploadUrl(storagePath, { upsert: false });
      if (error) return { id: file.id, error: "원본을 올릴 주소를 만들지 못했습니다." };
      return { id: file.id, status: "upload", bucket: PERSON_SELECT_BUCKET, storagePath, token: data.token };
    }));
  });
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  return uploadBatch(request, context, async (db, eventId, staffLabel, files, existing) => {
    const people = galleryRosterNameIndex(await loadPeople(db, eventId));
    const bucket = db.storage.from(PERSON_SELECT_BUCKET);
    return Promise.all(files.map(async (file) => {
      const known = existing.get(file.sourcePath);
      if (known) return { id: file.id, status: known === file.id ? "saved" : "existing" };
      const originalPath = galleryPhotoStoragePath(eventId, file.id, 1, "original");
      const previewPath = galleryPhotoStoragePath(eventId, file.id, 1, "preview");
      try {
        const { data: original, error: downloadError } = await bucket.download(originalPath);
        if (downloadError || !original || original.size !== file.size) throw new Error("올린 원본을 확인하지 못했습니다.");
        const bytes = Buffer.from(await original.arrayBuffer());
        const metadata = inspectGalleryJpeg(bytes);
        if (!metadata.isJpeg || !metadata.complete) throw new Error("JPG 형식의 사진만 올릴 수 있습니다.");
        const item = planGalleryImportItem(file.sourcePath, classifyGalleryPhotoLabel(file.sourcePath, metadata.xmpLabel, staffLabel), people);
        if (item.heldReason) throw new Error(item.heldReason);
        if (galleryImportItemSignature(item) !== file.classification) throw new Error("명단 또는 라벨이 달라졌습니다. 폴더를 다시 선택해 확인해 주세요.");
        const image = sharp(bytes);
        const { autoOrient, width, height } = await image.metadata();
        const preview = await image.rotate().resize({
          width: 1200, height: 1200, fit: "inside", withoutEnlargement: true,
        }).jpeg({ quality: 85 }).toBuffer();
        const { error: previewError } = await bucket.upload(previewPath, preview, { contentType: "image/jpeg", upsert: true });
        if (previewError) throw new Error("미리보기 사진을 저장하지 못했습니다.");
        const { data: savedId, error: saveError } = await db.rpc("save_person_select_gallery_photo", {
          p_event_id: eventId,
          p_delivery_id: file.id,
          p_source_path: file.sourcePath,
          p_file_name: file.sourcePath.split("/").at(-1),
          p_kind: item.kind,
          p_owner_ids: item.owners.map((person) => person.id),
          p_staff_label_value: staffLabel,
          p_is_staff_label: item.isStaffLabel,
          p_xmp_label: item.xmpLabel,
          p_size: original.size,
          p_width: autoOrient?.width ?? width ?? null,
          p_height: autoOrient?.height ?? height ?? null,
        });
        if (saveError) throw new Error(saveError.code === "40001"
          ? "명단 또는 갤러리 설정이 달라졌습니다. 폴더를 다시 선택해 확인해 주세요."
          : "사진과 배정 결과를 등록하지 못했습니다.");
        if (savedId === file.id) return { id: file.id, status: "saved", photo: item };
        if (!isRemoteJobUuid(savedId)) throw new Error("등록 상태를 확인하지 못했습니다. 다시 시도해 주세요.");
        const { error: cleanupError } = await bucket.remove([originalPath, previewPath]);
        if (cleanupError) console.error("[person-select] duplicate gallery upload cleanup", cleanupError);
        return { id: file.id, status: "existing" };
      } catch (error) {
        return { id: file.id, error: error instanceof Error ? error.message : "사진을 등록하지 못했습니다." };
      }
    }));
  });
}
