import type { NextRequest } from "next/server";
import sharp from "sharp";
import { isAdminSession } from "@/lib/passkey";
import { personSelectGroupPhotoId, personSelectGroupPhotoPath } from "@/lib/person-select/groupPhotos";
import { isIndividualPersonSelectAccessAllowed } from "@/lib/person-select/projectSettings";
import { ensurePersonSelectBucket, PERSON_SELECT_BUCKET } from "@/lib/person-select/server";
import { isRemoteJobUuid } from "@/lib/remote-jobs/requestValidation";
import { getSupabaseAdmin } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = ["icn1"];

const uploadLimit = 50 * 1024 * 1024;

type Context = { params: Promise<{ eventId: string }> };
type StorageBucket = ReturnType<ReturnType<typeof getSupabaseAdmin>["storage"]["from"]>;

function fail(error: string, status: number) {
  return Response.json({ ok: false, error }, { status });
}

async function exists(bucket: StorageBucket, path: string) {
  return (await bucket.exists(path)).data;
}

async function handleUpload(request: NextRequest, { params }: Context, complete: boolean) {
  if (!isAdminSession(request)) return fail("관리자 로그인이 필요합니다.", 401);
  const { eventId } = await params;
  if (!isRemoteJobUuid(eventId)) return fail("프로젝트를 찾을 수 없습니다.", 404);
  const body = await request.json().catch(() => null);
  if (typeof body?.relativePath !== "string" || !Number.isSafeInteger(body.size) || body.size < 1 || body.size > uploadLimit) {
    return fail("50MB 이하의 JPG 파일을 선택해 주세요.", 400);
  }

  let id: string;
  try {
    id = personSelectGroupPhotoId(body.relativePath);
  } catch {
    return fail("JPG 파일 경로를 확인해 주세요.", 400);
  }

  const db = getSupabaseAdmin();
  try {
    const { data: event, error } = await db.from("person_select_events").select("*").eq("id", eventId).maybeSingle();
    if (error) throw error;
    if (!event || event.delivery_mode === "gallery" || !isIndividualPersonSelectAccessAllowed(event.access_mode)) {
      return fail("개인별 고객 링크를 사용하는 프로젝트를 선택해 주세요.", 404);
    }

    const bucket = db.storage.from(PERSON_SELECT_BUCKET);
    if (!complete) await ensurePersonSelectBucket();
    const original = personSelectGroupPhotoPath(eventId, "original", id);
    const preview = personSelectGroupPhotoPath(eventId, "preview", id);
    const thumbnail = personSelectGroupPhotoPath(eventId, "thumbnail", id);
    if (await exists(bucket, thumbnail)) return Response.json({ ok: true, status: "existing" });

    if (!complete) {
      if (await exists(bucket, original)) return Response.json({ ok: true, status: "ready" });
      const { data, error: ticketError } = await bucket.createSignedUploadUrl(original, { upsert: false });
      if (ticketError) throw ticketError;
      return Response.json({ ok: true, status: "upload", bucket: PERSON_SELECT_BUCKET, storagePath: original, token: data.token });
    }

    const { data: image, error: downloadError } = await bucket.download(original);
    if (downloadError) throw downloadError;
    if (image.size !== body.size) return fail("선택한 사진과 업로드한 사진의 크기가 다릅니다.", 409);

    let previewImage: Buffer;
    let thumbnailImage: Buffer;
    try {
      const decoder = sharp(Buffer.from(await image.arrayBuffer()), { limitInputPixels: 100_000_000 });
      const metadata = await decoder.metadata();
      if (metadata.format !== "jpeg") throw new Error("Expected JPEG");
      [previewImage, thumbnailImage] = await Promise.all([
        decoder.clone().autoOrient().resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer(),
        decoder.autoOrient().resize(480, 480, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 75 }).toBuffer(),
      ]);
    } catch {
      const { error: removeError } = await bucket.remove([original]);
      if (removeError) console.error("[person-select] invalid group upload cleanup", removeError.name);
      return fail("읽을 수 있는 JPG 파일을 선택해 주세요.", 415);
    }

    const options = { contentType: "image/jpeg", upsert: true };
    const { error: previewError } = await bucket.upload(preview, previewImage, options);
    if (previewError) throw previewError;
    // The thumbnail becomes visible only after both the original and the preview are ready.
    const { error: thumbnailError } = await bucket.upload(thumbnail, thumbnailImage, options);
    if (thumbnailError) throw thumbnailError;
    return Response.json({ ok: true, status: "saved" });
  } catch (error) {
    console.error("[person-select] group photo upload failed", error instanceof Error ? error.name : "StorageError");
    return fail("단체사진을 올리지 못했습니다. 폴더를 다시 선택해 주세요.", 500);
  }
}

export function POST(request: NextRequest, context: Context) {
  return handleUpload(request, context, false);
}

export function PATCH(request: NextRequest, context: Context) {
  return handleUpload(request, context, true);
}
