import type { NextRequest } from "next/server";
import { findKioskQrPhoto, kioskJson, kioskResponse } from "@/lib/photo-share/kiosk/server";
import { KioskError } from "@/lib/photo-share/kiosk/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectSlug: string; photoId: string }> };

export function GET(request: NextRequest, context: Context) {
  return kioskResponse(async () => {
    const { projectSlug, photoId } = await context.params;
    const result = await findKioskQrPhoto(projectSlug, photoId);
    if (!result) throw new KioskError("사진을 찾지 못했습니다.", 404);
    const query = request.nextUrl.searchParams;
    const download = query.get("download") === "1";
    if (download || query.get("image") === "1") {
      return new Response(null, { status: 302, headers: {
        Location: download ? result.photo.download_url : result.photo.image_url,
        "Cache-Control": "private, no-store",
      } });
    }
    return kioskJson({ ok: true, ...result });
  });
}
