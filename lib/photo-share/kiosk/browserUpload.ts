import { readApiResponse } from "@/lib/http/apiResponse";
import { createUploadJpeg, parseJpegMetadata } from "@/lib/person-select/localImageDerivatives";
import { KIOSK_IMAGE_LIMIT } from "./types";

export const KIOSK_PHOTO_ACCEPT = ".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp";

async function preparePhoto(file: File) {
  if (!file.size || !/\.(jpe?g|png|webp)$/i.test(file.name)) {
    throw new Error("JPG, PNG 또는 WebP 사진을 선택해 주세요.");
  }
  if (file.size <= KIOSK_IMAGE_LIMIT && /\.jpe?g$/i.test(file.name)) {
    const metadata = parseJpegMetadata(await file.slice(0, 65_536).arrayBuffer());
    if (metadata && metadata.width * metadata.height <= 24_000_000) return file;
  }
  try {
    const preview = await createUploadJpeg(file, 2000, 0.88);
    return preview.size <= KIOSK_IMAGE_LIMIT ? preview : await createUploadJpeg(file, 1600, 0.8);
  } catch {
    throw new Error("사진 파일을 읽을 수 없습니다.");
  }
}

export async function uploadKioskPhoto(api: string, file: File, signal: AbortSignal) {
  const image = await preparePhoto(file);
  signal.throwIfAborted();
  const form = new FormData();
  form.append("file", image, file.name);
  const response = await fetch(api + "/photos", { method: "POST", body: form, signal });
  return readApiResponse<{ added: boolean }>(response, "사진 업로드");
}
