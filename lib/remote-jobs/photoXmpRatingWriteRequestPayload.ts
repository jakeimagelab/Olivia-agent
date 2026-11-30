import type { PhotoXmpRatingWritePayload } from "@/lib/photo-bridge/xmpRatingWriteTypes";
import { normalizeRemoteNasRelativePath } from "@/lib/remote-nas/path";
import { finiteNumber } from "./requestValidation";

export function normalizePhotoXmpRatingWritePayload(requested: Record<string, unknown>): PhotoXmpRatingWritePayload {
  const remotePath = normalizeRemoteNasRelativePath(typeof requested.remote_path === "string" ? requested.remote_path : "");
  if (!/^root-\d+(?:\/|$)/u.test(remotePath) || remotePath.length > 2_000 || /[\r\n]/u.test(remotePath)) {
    throw new Error("Mac Studio에서 작업 폴더를 선택해 주세요.");
  }
  if (!Array.isArray(requested.file_names) || !requested.file_names.length || requested.file_names.length > 10_000) {
    throw new Error("별점을 쓸 JPG 파일명은 1~10000개여야 합니다.");
  }
  const unique = new Map<string, string>();
  for (const name of requested.file_names) {
    if (typeof name !== "string" || name.length > 255 || name.startsWith("._") || /[/\\\x00-\x1f]/u.test(name) || !/\.jpe?g$/iu.test(name)) {
      throw new Error("JPG 또는 JPEG 파일명을 확인해 주세요.");
    }
    unique.set(name.normalize("NFC").toLocaleLowerCase("en-US"), name);
  }
  const fileNames = [...unique.values()];
  if (new TextEncoder().encode(JSON.stringify(fileNames)).length > 100_000) {
    throw new Error("별점을 쓸 파일명 목록이 너무 깁니다.");
  }
  const rating = finiteNumber(requested.rating, "별점", 0, 5, true);
  if (rating === undefined) throw new Error("별점이 필요합니다.");
  return { remote_path: remotePath, file_names: fileNames, rating };
}
