import { getSupabaseAdmin } from "@/lib/supabase";
import sharp from "sharp";
import { PERSON_SELECT_BUCKET } from "../server";

export const MAX_THUMB_BYTES = 1_000_000;
export const MAX_PREVIEW_BYTES = 3_500_000;

// Both identifiers come from the authenticated job, never from a client object key.
export function originalUploadObjects(eventId: string, fileId: string) {
  return { thumbPath: `${eventId}/${fileId}_thumb.jpg`, previewPath: `${eventId}/${fileId}_preview.jpg` };
}

export async function createDirectUploadTargets(eventId: string, fileId: string) {
  const { thumbPath, previewPath } = originalUploadObjects(eventId, fileId);
  const bucket = getSupabaseAdmin().storage.from(PERSON_SELECT_BUCKET);
  const [thumb, preview] = await Promise.all([
    bucket.createSignedUploadUrl(thumbPath, { upsert: false }),
    bucket.createSignedUploadUrl(previewPath, { upsert: false }),
  ]);
  if (thumb.error || preview.error) return null;
  return { thumb: thumb.data.signedUrl, preview: preview.data.signedUrl };
}

// Browser-generated JPEGs have short headers. Keep the validation read bounded even
// when a storage gateway ignores Range, and use the full object's length for limits.
async function checkJpeg(path: string, limit: number, maxEdge: number) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base || !key) throw new Error("Storage unavailable");
  const response = await fetch(`${base}/storage/v1/object/${PERSON_SELECT_BUCKET}/${path}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, Range: "bytes=0-16383" },
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000),
  });
  const size = response.status === 206
    ? Number(response.headers.get("content-range")?.match(/^bytes 0-\d+\/(\d+)$/i)?.[1])
    : Number(response.headers.get("content-length"));
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing upload");
  try {
    if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "image/jpeg"
      || !Number.isSafeInteger(size) || size <= 0 || size > limit) throw new Error("Invalid JPEG size");
    const header = new Uint8Array(Math.min(16384, size));
    let offset = 0;
    while (offset < header.length) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = value.subarray(0, header.length - offset);
      header.set(chunk, offset);
      offset += chunk.length;
    }
    const metadata = await sharp(header.subarray(0, offset)).metadata();
    if (metadata.format !== "jpeg" || !metadata.width || !metadata.height || Math.max(metadata.width, metadata.height) > maxEdge) throw new Error("Invalid JPEG header");
    return metadata;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export async function validateDirectOriginalUpload(eventId: string, fileId: string) {
  const { thumbPath, previewPath } = originalUploadObjects(eventId, fileId);
  const [, preview] = await Promise.all([
    checkJpeg(thumbPath, MAX_THUMB_BYTES, 480),
    checkJpeg(previewPath, MAX_PREVIEW_BYTES, 1600),
  ]);
  return preview;
}
