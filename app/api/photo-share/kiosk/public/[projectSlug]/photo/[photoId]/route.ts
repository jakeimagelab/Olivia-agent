import type { NextRequest } from "next/server";
import { findKioskQrPhoto, kioskJson, kioskQrPhotoImage, kioskResponse } from "@/lib/photo-share/kiosk/server";
import { KioskError } from "@/lib/photo-share/kiosk/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectSlug: string; photoId: string }> };

export function GET(request: NextRequest, context: Context) {
  return kioskResponse(async () => {
    const { projectSlug, photoId } = await context.params;
    const query = request.nextUrl.searchParams;
    const download = query.get("download") === "1";
    if (download || query.get("image") === "1") {
      const image = await kioskQrPhotoImage(projectSlug, photoId, download);
      if (!image) throw new KioskError("사진을 찾지 못했습니다.", 404);
      return image;
    }
    const photo = await findKioskQrPhoto(projectSlug, photoId);
    if (!photo) throw new KioskError("사진을 찾지 못했습니다.", 404);
    return kioskJson({ ok: true, ...photo });
  });
}
