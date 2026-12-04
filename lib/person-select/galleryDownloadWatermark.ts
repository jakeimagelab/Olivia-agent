import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { PERSON_SELECT_BUCKET } from "./server";

let cachedLogo: { path: string; bytes: Promise<Buffer> } | undefined;

export function loadGalleryDownloadLogo(db: SupabaseClient, path: string) {
  if (cachedLogo?.path === path) return cachedLogo.bytes;
  const bytes = (async () => {
    const { data, error } = await db.storage.from(PERSON_SELECT_BUCKET).download(path);
    if (error || !data) throw new Error("다운로드 워터마크 로고를 불러오지 못했습니다.");
    return Buffer.from(await data.arrayBuffer());
  })();
  cachedLogo = { path, bytes };
  void bytes.catch(() => {
    if (cachedLogo?.bytes === bytes) cachedLogo = undefined;
  });
  return bytes;
}

export async function galleryWatermarkedJpeg(input: Buffer | string, logo: Buffer) {
  const photo = sharp(input).autoOrient();
  const { autoOrient, width, height } = await photo.metadata();
  const photoWidth = autoOrient?.width ?? width;
  const photoHeight = autoOrient?.height ?? height;
  if (!photoWidth || !photoHeight) throw new Error("사진의 크기를 읽을 수 없습니다.");

  const { data, info } = await sharp(logo).trim({ background: "#030106", threshold: 18 }).resize({
    width: Math.max(1, Math.round(photoWidth * .16)),
    height: Math.max(1, Math.round(photoHeight * .065)),
    fit: "inside",
  }).toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });

  const shadow = Buffer.alloc(data.length);
  for (let offset = 0; offset < data.length; offset += 4) {
    const brightness = Math.max(data[offset], data[offset + 1], data[offset + 2]);
    const strength = Math.max(0, brightness - 16) / 239;
    const scale = brightness === 0 ? 0 : 255 / brightness;
    data[offset] = Math.round(data[offset] * scale);
    data[offset + 1] = Math.round(data[offset + 1] * scale);
    data[offset + 2] = Math.round(data[offset + 2] * scale);
    data[offset + 3] = Math.round(data[offset + 3] * strength * .9);
    shadow[offset + 3] = Math.round(data[offset + 3] * .62);
  }

  const raw = { width: info.width, height: info.height, channels: 4 as const };
  const left = Math.floor((photoWidth - info.width) / 2);
  const bottomMargin = Math.max(1, Math.round(photoHeight * .025));
  const top = Math.max(0, photoHeight - info.height - bottomMargin);
  const shadowTop = Math.min(photoHeight - info.height, top + Math.max(1, Math.round(photoHeight * .0015)));
  const shadowImage = await sharp(shadow, { raw }).blur(Math.max(.3, photoHeight * .0015)).png().toBuffer();

  return photo.composite([
    { input: shadowImage, left, top: shadowTop },
    { input: data, raw, left, top },
  ]).keepMetadata().jpeg({ quality: 94, chromaSubsampling: "4:4:4" });
}
