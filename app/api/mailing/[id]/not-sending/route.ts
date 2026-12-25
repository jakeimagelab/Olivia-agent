import { NextRequest, NextResponse } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";
import { dismissHomeItem, restoreHomeItem } from "@/lib/olivia/homeDismissals";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

async function change(req: NextRequest, { params }: Context, apply: typeof dismissHomeItem, failure: string) {
  if (!isAdminSession(req)) return NextResponse.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { id } = await params;
  try {
    const db = getSupabaseAdmin();
    const { data, error } = await db.from("mailing_queue").select("id").eq("id", id).maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ ok: false, error: "메일을 찾지 못했습니다." }, { status: 404 });
    await apply(db, "mailing.not_sending", { id: String(data.id) });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[mailing/not-sending]", error);
    return NextResponse.json({ ok: false, error: failure }, { status: 500 });
  }
}

// 메일을 홈의 발송 대기에서 뺀다. 초안은 메일 화면에 그대로 있어 나중에 보낼 수 있다.
export const POST = (req: NextRequest, context: Context) => change(req, context, dismissHomeItem, "발송 대기에서 빼지 못했습니다.");

// 방금 누른 "안 보냄"을 되돌린다.
export const DELETE = (req: NextRequest, context: Context) => change(req, context, restoreHomeItem, "발송 대기로 되돌리지 못했습니다.");
