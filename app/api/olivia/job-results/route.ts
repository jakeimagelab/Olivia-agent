import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getOrCreateAssistantConversation, saveAssistantMessage } from "@/lib/assistant/conversations/service";
import { ensurePrimaryAssistantOwner } from "@/lib/assistant/owners/service";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const bodySchema = z.object({
  jobId: z.uuid(),
  label: z.string().trim().min(1).max(60),
  state: z.enum(["done", "error", "cancelled"]),
  text: z.string().trim().min(1).max(1_000),
});

// 브라우저에서 끝난 사진 작업의 결과를 채팅 기록에 남긴다. Mac Studio 작업은 worker/report가 남긴다.
export async function POST(req: NextRequest) {
  if (!isAdminSession(req)) return NextResponse.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ ok: false, error: "작업 결과를 확인해 주세요." }, { status: 400 });
  const { jobId, label, state, text } = body.data;
  try {
    const db = getSupabaseAdmin();
    const owner = await ensurePrimaryAssistantOwner(db);
    const conversation = await getOrCreateAssistantConversation(db, owner.id);
    const content = state === "error" ? `${label}: 끝내지 못했어요. ${text}` : `${label}: ${text}`;
    const saved = await saveAssistantMessage(db, {
      ownerId: owner.id, conversationId: conversation.id, role: "assistant", channel: "web", content,
      externalMessageId: `job-result:${jobId}:${state}`,
      metadata: { blocks: [{ type: "text", text: content }], routeDecision: "PHOTO_JOB_RESULT" },
    });
    return NextResponse.json({ ok: true, duplicate: saved.duplicate });
  } catch (error) {
    console.error("[job-results]", error);
    return NextResponse.json({ ok: false, error: "작업 결과를 남기지 못했어요." }, { status: 500 });
  }
}
