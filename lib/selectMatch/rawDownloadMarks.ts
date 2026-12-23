export const RAW_DOWNLOAD_MARKS_CLEANUP_ACTION = "PHOTO_RAW_CLEAN_DOWNLOAD_MARKS";

export function normalizeRawDownloadMarksPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || /[\\\0]/u.test(value)) {
    throw new Error("Mac Studio의 Selected_RAW 폴더를 선택해 주세요.");
  }
  const segments = value.slice(1).replace(/\/+$/u, "").split("/");
  if (segments.some((segment) => !segment || segment.startsWith(".")) || segments.at(-1)?.toLowerCase() !== "selected_raw") {
    throw new Error("Selected_RAW 폴더에서만 다운로드 표시를 정리할 수 있습니다.");
  }
  return "/" + segments.join("/");
}

export type RawDownloadMarksCleanupResult = {
  ok: true;
  outputDir: string;
  cleaned: number;
  alreadyClean: number;
  failed: number;
  canceled: boolean;
  failures: Array<{ path: string; error: string }>;
};
