import type { SupabaseClient } from "@supabase/supabase-js";
import { getOrCreateAssistantConversation, saveAssistantMessage } from "@/lib/assistant/conversations/service";
import { ensurePrimaryAssistantOwner } from "@/lib/assistant/owners/service";
import { NAS_NOTICE_TEXT } from "@/lib/olivia/mobile/chatNotices";
import { requestMacStudioCheck } from "@/lib/remote-jobs/macStudioCheck";

export const NAS_RECOVERED_TEXT = NAS_NOTICE_TEXT.back;

/** 채팅에 한 줄 남긴다. 같은 key로는 여러 번 불러도 한 줄만 남는다. */
export async function saveNasChatLine(db: SupabaseClient, key: string, text: string): Promise<void> {
  const owner = await ensurePrimaryAssistantOwner(db);
  const conversation = await getOrCreateAssistantConversation(db, owner.id);
  await saveAssistantMessage(db, {
    ownerId: owner.id, conversationId: conversation.id, role: "assistant", channel: "web", content: text,
    externalMessageId: `nas:${key}`, metadata: { blocks: [{ type: "text", text }], routeDecision: "NAS_RECONNECT" },
  });
}

/** 채팅에서 "NAS 다시 연결해줘"라고 했을 때의 대답. 화면의 [다시 연결]과 같은 작업을 맡긴다. */
export async function requestNasReconnectFromChat(db: SupabaseClient): Promise<string> {
  try {
    const result = await requestMacStudioCheck(db, "reconnect", { fromChat: true });
    if ("problem" in result) return result.problem;
    return "connected" in result ? "NAS는 지금 연결돼 있어요." : "맥스튜디오에 NAS를 다시 연결하라고 했어요. 결과는 여기에 남길게요.";
  } catch (error) {
    console.error("[nas-reconnect] 채팅 요청 실패", error);
    return "맥스튜디오에 요청을 보내지 못했어요. 잠시 뒤 다시 말해 주세요.";
  }
}

/** 채팅에서 맡긴 재연결이 실패하면 이유를 남긴다. 성공은 점검 결과가 올 때 한 줄로 남는다. */
export async function reportNasReconnectToChat(db: SupabaseClient, job: { id: string; payload: unknown }, outcome: { result?: unknown; error?: string | null }): Promise<void> {
  if ((job.payload as { from_chat?: unknown } | null)?.from_chat !== true) return;
  const result = outcome.result as { connected?: unknown; reason?: unknown } | null | undefined;
  if (result?.connected === true) return;
  const reason = typeof result?.reason === "string" ? result.reason : outcome.error || "맥스튜디오 Finder에서 연결해 주세요.";
  await saveNasChatLine(db, `job:${job.id}`, `NAS에 다시 연결하지 못했어요. ${reason}`);
}
