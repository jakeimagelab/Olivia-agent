import sharp from "sharp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { KioskError } from "./validation";

export const KIOSK_BUCKET = "photo-kiosk";
const kioskThumbnailCache = "public, max-age=31536000, immutable";

export function kioskPhotoPaths(projectId: string, assetId: string) {
  const base = projectId + "/photos/" + assetId;
  return { preview: base + "/preview.jpg", thumb: base + "/thumb.jpg" };
}

export function kioskLogoPath(projectId: string, assetId: string) {
  return projectId + "/logos/" + assetId + ".webp";
}

export function kioskBackgroundPath(projectId: string, assetId: string) {
  return projectId + "/backgrounds/" + assetId + ".webp";
}

export function kioskLandscapeBackgroundPath(projectId: string, assetId: string) {
  return projectId + "/landscape-backgrounds/" + assetId + ".webp";
}

async function decodeImage(file: File) {
  const input = sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 24_000_000 });
  try {
    const { format, width, height, orientation } = await input.metadata();
    if (width && height && (format === "jpeg" || format === "png" || format === "webp")) {
      const rotated = (orientation ?? 1) >= 5;
      return { input: input.autoOrient(), width: rotated ? height : width, height: rotated ? width : height };
    }
  } catch {
    // The decoder may reject files that claim to be supported image types.
  }
  throw new KioskError("JPG, PNG 또는 WebP 이미지를 올려 주세요.", 415);
}

export async function storeKioskPhoto(db: SupabaseClient, projectId: string, assetId: string, file: File) {
  const { input, width, height } = await decodeImage(file);
  const [preview, thumb] = await Promise.all([
    input.clone().resize(2000, 2000, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toBuffer(),
    input.resize(480, 480, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 70, mozjpeg: true }).toBuffer(),
  ]).catch(() => { throw new KioskError("이미지를 읽지 못했습니다."); });

  const paths = kioskPhotoPaths(projectId, assetId);
  const uploads = await Promise.allSettled([
    upload(db, paths.preview, preview, "image/jpeg"),
    upload(db, paths.thumb, thumb, "image/jpeg", kioskThumbnailCache),
  ]);
  if (uploads.some((result) => result.status === "rejected")) {
    await removeKioskAssets(db, Object.values(paths));
    throw new KioskError("사진을 저장하지 못했습니다. 다시 시도해 주세요.", 503);
  }
  return { width, height };
}

const projectImageSizes = {
  logo: [600, 600],
  background: [1600, 2200],
  "landscape-background": [1920, 1080],
};

export async function storeKioskProjectImage(db: SupabaseClient, path: string, file: File, kind: keyof typeof projectImageSizes) {
  const { input } = await decodeImage(file);
  const [width, height] = projectImageSizes[kind];
  const image = await input.resize(width, height, { fit: "inside", withoutEnlargement: true }).webp({ quality: 84 }).toBuffer()
    .catch(() => { throw new KioskError("행사 이미지를 읽지 못했습니다."); });
  try {
    await upload(db, path, image, "image/webp");
  } catch {
    await removeKioskAssets(db, [path]);
    throw new KioskError("행사 이미지를 저장하지 못했습니다. 다시 시도해 주세요.", 503);
  }
}

async function upload(db: SupabaseClient, path: string, buffer: Buffer, contentType: string, cacheControl?: string) {
  const { error } = await db.storage.from(KIOSK_BUCKET).upload(path, buffer, {
    contentType, upsert: false, ...(cacheControl && { headers: { "Cache-Control": cacheControl } }),
  });
  if (error) throw error;
}

export async function removeKioskAssets(db: SupabaseClient, paths: string[]) {
  try {
    const { error } = await db.storage.from(KIOSK_BUCKET).remove(paths);
    if (error) throw error;
    return true;
  } catch {
    console.error("[photo-kiosk] Retired asset cleanup failed", paths);
    return false;
  }
}
