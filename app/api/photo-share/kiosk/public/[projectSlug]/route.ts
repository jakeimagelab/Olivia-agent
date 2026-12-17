import type { NextRequest } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { enforcePublicSelectionRateLimit } from "@/lib/select-gallery/publicSelectionServer";
import { readPublicSelectionJson } from "@/lib/select-gallery/publicSelectionValidation";
import { normalizeLoginName } from "@/lib/person-select/folderRules";
import { kioskJson, kioskResponse, listKioskPhotos, requireKioskProject } from "@/lib/photo-share/kiosk/server";
import { kioskGridSettings } from "@/lib/photo-share/kiosk/types";
import { KioskError, kioskName, kioskRequestSchema } from "@/lib/photo-share/kiosk/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectSlug: string }> };

export function GET(request: NextRequest, context: Context) {
  return kioskResponse(async () => {
    const { projectSlug } = await context.params;
    const project = await requireKioskProject("slug", projectSlug);
    const grid_mode_enabled = project.grid_mode_enabled === true;
    const grid = kioskGridSettings(project);
    const features = {
      ...grid,
      search_enabled: project.search_enabled,
      mail_request_enabled: !grid_mode_enabled && project.mail_request_enabled,
      grid_mode_enabled,
      ...(grid_mode_enabled ? {
        event_name: project.event_name,
        grid_slogan: project.grid_slogan,
        grid_background_asset_id: project.grid_background_asset_id,
        grid_landscape_background_asset_id: project.grid_landscape_background_asset_id,
        logo_asset_id: project.logo_asset_id,
      } : {}),
    };
    const query = request.nextUrl.searchParams.get("name");
    let name = "";
    if (query !== null) {
      if (!features.search_enabled) {
        return kioskJson({ ok: false, error: "검색을 사용하지 않는 행사입니다.", ...features }, 400);
      }
      const parsed = kioskName.safeParse(query);
      if (!parsed.success) throw new KioskError("검색할 이름을 확인해 주세요.");
      name = normalizeLoginName(parsed.data);
      await enforcePublicSelectionRateLimit({
        db: getSupabaseAdmin(), request, token: project.id, action: "kiosk-name-search", limit: 90,
      });
    }
    const photos = grid_mode_enabled && !name
      ? await listKioskPhotos(project.id, name, project.slug, grid)
      : await listKioskPhotos(project.id, name);
    return kioskJson({ ok: true, photos, ...features });
  });
}

export function POST(request: NextRequest, context: Context) {
  return kioskResponse(async () => {
    const { projectSlug } = await context.params;
    const project = await requireKioskProject("slug", projectSlug);
    if (project.grid_mode_enabled || !project.mail_request_enabled) throw new KioskError("메일요청을 받지 않는 행사입니다.", 403);
    const db = getSupabaseAdmin();
    await enforcePublicSelectionRateLimit({ db, request, token: project.id, action: "kiosk-request", limit: 20 });

    const parsed = kioskRequestSchema.safeParse(await readPublicSelectionJson(request));
    if (!parsed.success) throw new KioskError("성함, 연락처, 메일주소와 요청 사진을 확인해 주세요.");
    const data = parsed.data;
    const result = await db.rpc("kiosk_submit_request", {
      p_id: data.requestId,
      p_project_id: project.id,
      p_name: data.name,
      p_organization: data.organization,
      p_phone: data.phone,
      p_email: data.email,
      p_photo_ids: data.photoIds,
    });
    if (result.error?.code === "22023" || result.error?.code === "23505" || result.data === false) {
      throw new KioskError("요청 사진을 다시 선택해 주세요.", 409);
    }
    if (result.error) throw result.error;
    if (result.data !== true) throw new KioskError("요청을 저장하지 못했습니다. 다시 시도해 주세요.", 503);
    return kioskJson({ ok: true }, 201);
  });
}
