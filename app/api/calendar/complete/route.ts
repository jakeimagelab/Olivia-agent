import { NextRequest, NextResponse } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";
import { setScheduleCompleted } from "@/lib/olivia/scheduleCheck";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// 홈의 일정 체크. 일정 완료 값과 업무 카드의 체크를 함께 바꿔 두 화면이 어긋나지 않게 한다.
export async function POST(req: NextRequest) {
  if (!isAdminSession(req)) return NextResponse.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const body = await req.json().catch(() => null) as { id?: unknown; completed?: unknown } | null;
  if (typeof body?.id !== "string" || !body.id || typeof body.completed !== "boolean") {
    return NextResponse.json({ ok: false, error: "일정과 완료 여부가 필요합니다." }, { status: 400 });
  }
  try {
    const task = await setScheduleCompleted(getSupabaseAdmin(), body.id, body.completed);
    if (!task) return NextResponse.json({ ok: false, error: "일정을 찾지 못했습니다." }, { status: 404 });
    return NextResponse.json({ ok: true, task });
  } catch (error) {
    console.error("[calendar/complete]", error);
    return NextResponse.json({ ok: false, error: "일정 체크를 저장하지 못했습니다." }, { status: 500 });
  }
}
