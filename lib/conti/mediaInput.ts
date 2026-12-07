import type { ContiMedia } from "@/components/conti/v2/types";

const MEDIA_TEXT = new Map<string, ContiMedia>([
  ["사진", "photo"],
  ["사진만", "photo"],
  ["photo", "photo"],
  ["영상", "video"],
  ["영상만", "video"],
  ["video", "video"],
  ["사진+영상", "photo_video"],
  ["영상+사진", "photo_video"],
  ["사진영상", "photo_video"],
  ["photo_video", "photo_video"],
  ["없음", "none"],
  ["촬영없음", "none"],
  ["none", "none"],
  ["", "none"],
  ["—", "none"],
  ["-", "none"],
]);

export function parseContiMediaText(text: string): ContiMedia | null {
  const value = text.normalize("NFKC").toLowerCase().replace(/\s+/g, "").replace(/및|[·/&]/g, "+");
  return MEDIA_TEXT.get(value) ?? null;
}
