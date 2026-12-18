import type { NextRequest } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { canManageKiosk } from "@/lib/photo-share/kiosk/adminSession";
import { KIOSK_BUCKET, kioskBackgroundPath, kioskLandscapeBackgroundPath, kioskLogoPath, kioskPhotoPaths } from "@/lib/photo-share/kiosk/images";
import { kioskResponse, requireKioskProject } from "@/lib/photo-share/kiosk/server";
import { KioskError, kioskUuid } from "@/lib/photo-share/kiosk/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectSlug: string; photoId: string }> };

export function GET(request: NextRequest, context: Context) {
  return kioskResponse(async () => {
    const { projectSlug, photoId } = await context.params;
    const project = await requireKioskProject("slug", projectSlug);
    const projectImage = photoId === "logo" ? { assetId: project.logo_asset_id, path: kioskLogoPath }
      : photoId === "background" ? { assetId: project.grid_background_asset_id, path: kioskBackgroundPath }
      : photoId === "landscape-background" ? { assetId: project.grid_landscape_background_asset_id, path: kioskLandscapeBackgroundPath }
      : null;
    const backgroundAdminOnly = projectImage && photoId !== "logo" && !project.grid_mode_enabled;
    if (backgroundAdminOnly && !canManageKiosk(request)) throw new KioskError("사진을 찾지 못했습니다.", 404);
    const db = getSupabaseAdmin();
    let assetId = projectImage?.assetId;
    if (!projectImage) {
      if (!kioskUuid.safeParse(photoId).success) throw new KioskError("사진을 찾지 못했습니다.", 404);
      const { data, error } = await db.from("kiosk_photos").select("asset_id")
        .eq("project_id", project.id).eq("id", photoId).maybeSingle<{ asset_id: string }>();
      if (error) throw error;
      assetId = data?.asset_id ?? null;
    }
    if (!assetId) throw new KioskError("사진을 찾지 못했습니다.", 404);

    const thumb = request.nextUrl.searchParams.get("size") === "thumb";
    const path = projectImage ? projectImage.path(project.id, assetId)
      : kioskPhotoPaths(project.id, assetId)[thumb ? "thumb" : "preview"];
    const { data, error } = await db.storage.from(KIOSK_BUCKET).download(path);
    if (error) throw error;
    const versioned = !backgroundAdminOnly && request.nextUrl.searchParams.get("v") === assetId;
    return new Response(data, {
      headers: {
        "Content-Type": projectImage ? "image/webp" : "image/jpeg",
        "Content-Disposition": "inline",
        "Cache-Control": versioned ? "private, max-age=3600, immutable" : "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
