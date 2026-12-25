import { NextRequest, NextResponse } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";
import { dismissHomeItem, restoreHomeItem } from "@/lib/olivia/homeDismissals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function change(req: NextRequest, apply: typeof dismissHomeItem, failure: string) {
  if (!isAdminSession(req)) return NextResponse.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const body = await req.json().catch(() => null) as { id?: unknown } | null;
  if (typeof body?.id !== "string" || !body.id) return NextResponse.json({ ok: false, error: "일정을 확인해 주세요." }, { status: 400 });
  try {
    const db = getSupabaseAdmin();
    const { data, error } = await db.from("calendar_tasks").select("id,date").eq("id", body.id).maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ ok: false, error: "일정을 찾지 못했습니다." }, { status: 404 });
    await apply(db, "schedule.not_done", { id: String(data.id), date: String(data.date) });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[calendar/not-done]", error);
    return NextResponse.json({ ok: false, error: failure }, { status: 500 });
  }
}

// 지난 일정을 "안 했음"으로 닫는다. 일정은 미완료인 채로 남고, 끝났는지 다시 묻지 않는다.
export const POST = (req: NextRequest) => change(req, dismissHomeItem, "안 했음으로 저장하지 못했습니다.");

// 방금 누른 "안 했음"을 되돌린다.
export const DELETE = (req: NextRequest) => change(req, restoreHomeItem, "안 했음을 되돌리지 못했습니다.");
