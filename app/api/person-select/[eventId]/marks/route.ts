import type { NextRequest } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";
import { isRemoteJobUuid } from "@/lib/remote-jobs/requestValidation";
import { parseAdminMarks } from "@/lib/person-select/adminMarks";
import { AdminMarksError, saveAdminMarks } from "@/lib/person-select/server/adminMarksService";

export const dynamic = "force-dynamic";

export async function PUT(request: NextRequest, context: { params: Promise<{ eventId: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { eventId } = await context.params;
  const marks = parseAdminMarks((await request.json().catch(() => null))?.marks);
  if (!isRemoteJobUuid(eventId) || !marks) {
    return Response.json({ ok: false, error: "바꿀 사진과 별점·컬러를 확인해 주세요." }, { status: 400 });
  }
  try {
    return Response.json({ ok: true, ...await saveAdminMarks(getSupabaseAdmin(), eventId, marks) });
  } catch (error) {
    if (error instanceof AdminMarksError) return Response.json({ ok: false, error: error.message }, { status: error.status });
    console.error("[person-select] admin marks failed", { eventId, error });
    return Response.json({ ok: false, error: "선택을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요." }, { status: 500 });
  }
}
