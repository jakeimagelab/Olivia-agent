import { NextRequest, NextResponse } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";
import { dismissHomeItem } from "@/lib/olivia/homeDismissals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// 메일을 홈의 발송 대기에서 뺀다. 초안은 메일 화면에 그대로 있어 나중에 보낼 수 있다.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isAdminSession(req)) return NextResponse.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { id } = await params;
  try {
    const db = getSupabaseAdmin();
    const { data, error } = await db.from("mailing_queue").select("id").eq("id", id).maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ ok: false, error: "메일을 찾지 못했습니다." }, { status: 404 });
    await dismissHomeItem(db, "mailing.not_sending", { id: String(data.id) });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[mailing/not-sending]", error);
    return NextResponse.json({ ok: false, error: "발송 대기에서 빼지 못했습니다." }, { status: 500 });
  }
}
