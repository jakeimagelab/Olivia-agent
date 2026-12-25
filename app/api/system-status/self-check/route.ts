import { NextRequest } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { requestMacStudioCheck } from "@/lib/remote-jobs/macStudioCheck";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** [다시 확인]과 [다시 연결]. 맥스튜디오에 맡긴 작업의 번호를 돌려주고, 화면이 그 결과를 기다린다. */
export async function POST(request: NextRequest) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const body = await request.json().catch(() => null) as { action?: unknown } | null;
  if (body?.action !== "check" && body?.action !== "reconnect") return Response.json({ ok: false, error: "할 일을 확인해 주세요." }, { status: 400 });
  try {
    const result = await requestMacStudioCheck(getSupabaseAdmin(), body.action);
    return "problem" in result
      ? Response.json({ ok: false, error: result.problem }, { status: 409 })
      : Response.json({ ok: true, ...result });
  } catch (error) {
    console.error("[system-status/self-check]", error);
    return Response.json({ ok: false, error: "맥스튜디오에 요청을 보내지 못했어요. 잠시 뒤 다시 눌러 주세요." }, { status: 500 });
  }
}
