import { NextRequest } from "next/server";
import { dismissHomeItem, restoreHomeItem } from "@/lib/olivia/homeDismissals";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function change(request: NextRequest, apply: typeof dismissHomeItem, failure: string) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const id = request.nextUrl.searchParams.get("outage") ?? "";
  if (!Number.isFinite(Date.parse(id))) return Response.json({ ok: false, error: "닫을 알림을 확인해 주세요." }, { status: 400 });
  try {
    await apply(getSupabaseAdmin(), "nas.reconnect_failed", { id });
    return Response.json({ ok: true });
  } catch (error) {
    console.error("[system-status/nas-alert]", error);
    return Response.json({ ok: false, error: failure }, { status: 500 });
  }
}

// 이번 끊김의 알림을 닫는다. 같은 끊김으로는 다시 묻지 않는다.
export const POST = (request: NextRequest) => change(request, dismissHomeItem, "알림을 닫지 못했어요. 다시 눌러 주세요.");

// 방금 닫은 알림을 되돌린다.
export const DELETE = (request: NextRequest) => change(request, restoreHomeItem, "알림을 되돌리지 못했어요. 다시 눌러 주세요.");
