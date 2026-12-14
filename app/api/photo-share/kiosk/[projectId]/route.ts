import type { NextRequest } from "next/server";
import { z } from "zod";
import { getSupabaseAdmin } from "@/lib/supabase";
import {
  deleteKioskPhoto, kioskAdminResponse, kioskJson, listKioskAdminPhotos, listKioskRequests,
  requireKioskProject, rotateKioskToken, updateKioskProject,
} from "@/lib/photo-share/kiosk/server";
import { KioskError, kioskFormData, kioskName, kioskUuid } from "@/lib/photo-share/kiosk/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };
const actions = z.discriminatedUnion("action", [
  z.object({ action: z.literal("rotate-token") }),
  z.object({ action: z.literal("request"), id: kioskUuid, sent: z.boolean() }),
  z.object({ action: z.literal("photo"), id: kioskUuid, matched_name: kioskName.nullable() }),
  z.object({ action: z.literal("delete-photo"), id: kioskUuid }),
  z.object({ action: z.literal("photo-grid-span"), id: kioskUuid, grid_span_override: z.literal([1, 2]).nullable() }),
]);

export function GET(request: NextRequest, context: Context) {
  return kioskAdminResponse(request, async () => {
    const { projectId } = await context.params;
    const project = await requireKioskProject("id", projectId);
    const [photos, requests] = await Promise.all([listKioskAdminPhotos(projectId), listKioskRequests(projectId)]);
    return kioskJson({ ok: true, project, photos, requests });
  });
}

export function PATCH(request: NextRequest, context: Context) {
  return kioskAdminResponse(request, async () => {
    const { projectId } = await context.params;
    const project = await requireKioskProject("id", projectId);
    if (request.headers.get("content-type")?.startsWith("multipart/form-data")) {
      const updated = await updateKioskProject(project, await kioskFormData(request));
      return kioskJson({ ok: true, project: updated });
    }

    const parsed = actions.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new KioskError("변경할 항목을 확인해 주세요.");
    const action = parsed.data;
    if (action.action === "rotate-token") {
      return kioskJson({ ok: true, uploadToken: await rotateKioskToken(projectId) });
    }
    if (action.action === "delete-photo") {
      return kioskJson({ ok: true, ...await deleteKioskPhoto(project.id, action.id) });
    }

    const db = getSupabaseAdmin();
    if (action.action === "photo-grid-span") {
      const { data, error } = await db.rpc("kiosk_set_photo_grid_span", {
        p_project_id: project.id, p_photo_id: action.id, p_grid_span: action.grid_span_override,
      }).maybeSingle();
      if (error) throw error;
      if (!data) throw new KioskError("사진을 찾지 못했습니다.", 404);
      return kioskJson({ ok: true, photo: data });
    }
    if (action.action === "request") {
      const { data, error } = await db.from("kiosk_requests")
        .update({ sent_at: action.sent ? new Date().toISOString() : null }).eq("project_id", project.id)
        .eq("id", action.id).select("id,sent_at").maybeSingle();
      if (error) throw error;
      if (!data) throw new KioskError("요청서를 찾지 못했습니다.", 404);
      return kioskJson({ ok: true, request: data });
    }

    const { data, error } = await db.from("kiosk_photos").update({
      matched_name: action.matched_name,
      match_status: action.matched_name ? "확정" : "확인필요",
      updated_at: new Date().toISOString(),
    }).eq("project_id", project.id).eq("id", action.id)
      .select("id,matched_name,match_status").maybeSingle();
    if (error) throw error;
    if (!data) throw new KioskError("사진을 찾지 못했습니다.", 404);
    return kioskJson({ ok: true, photo: data });
  });
}
