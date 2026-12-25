import { NextRequest } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { isAdminSession } from "@/lib/passkey";
import { isRemoteJobUuid } from "@/lib/remote-jobs/requestValidation";
import { ACTIONABLE_PHOTO_PROJECT_STATUSES } from "@/lib/photo-storage/notificationPolicy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// [이미 했음]·[3일 뒤]로 확인 목록에서 뺀 폴더를 되돌린다. 작업 상태와 파일은 바꾸지 않는다.
export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { id } = await context.params;
  if (!isRemoteJobUuid(id)) return Response.json({ ok: false, error: "올바르지 않은 프로젝트 ID입니다." }, { status: 400 });
  try {
    const { data: project, error } = await getSupabaseAdmin().from("photo_storage_projects")
      .update({ notification_dismissed_at: null, notification_deferred_until: null, updated_at: new Date().toISOString() })
      .eq("id", id).in("status", [...ACTIONABLE_PHOTO_PROJECT_STATUSES]).select("*").maybeSingle();
    if (error) throw error;
    if (!project) return Response.json({ ok: false, error: "그사이 작업 상태가 바뀌어 되돌릴 수 없습니다." }, { status: 409 });
    return Response.json({ ok: true, project });
  } catch (error) {
    console.error("[photo-storage restore]", error);
    return Response.json({ ok: false, error: "확인 목록으로 되돌리지 못했습니다." }, { status: 500 });
  }
}
