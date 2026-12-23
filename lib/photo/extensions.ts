export const RAW_PHOTO_EXTENSIONS = new Set([
  "arw",
  "cr3",
  "cr2",
  "nef",
  "raf",
  "dng",
  "orf",
  "rw2",
]);

export const CAMERA_JPG_EXTENSIONS = new Set([
  "jpg",
  "jpeg",
]);

export const SELECTABLE_IMAGE_EXTENSIONS = new Set([
  "jpg",
  "jpeg",
  "heic",
  "heif",
  "tif",
  "tiff",
  "webp",
  "png",
]);

export function isHiddenSystemFile(name: string): boolean {
  return name.startsWith(".");
}

/** Chromium writes download metadata onto copied RAW files on macOS. */
export function assertBrowserFileTransferAllowed(...names: string[]) {
  if (names.some((name) => typeof name === "string" && RAW_PHOTO_EXTENSIONS.has(name.split(".").at(-1)?.toLowerCase() ?? ""))) {
    throw new Error("RAW 복사·이동은 Mac Studio의 사진 폴더에서 실행해 주세요.");
  }
}
