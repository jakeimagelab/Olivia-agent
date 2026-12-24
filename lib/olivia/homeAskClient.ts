"use client";

import type { HomeAskAnswer } from "@/lib/olivia/homeAsks";
import { useOliviaConversationStore } from "@/lib/store/useOliviaConversationStore";

export const HOME_ASK_INTERVAL_MS = 10 * 60_000;
/** 승인처럼 상태 패널이 바뀌는 일을 채팅에서 했을 때 홈이 바로 다시 읽게 한다. */
export const HOME_STATUS_CHANGED_EVENT = "olivia-home-status-changed";

async function postHomeAsk(body: Record<string, unknown>) {
  const response = await fetch("/api/olivia/home-asks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null) as { ok?: boolean; error?: string; changed?: number; tidied?: number } | null;
  if (!response.ok || !payload?.ok) throw new Error(payload?.error || "처리하지 못했어요. 다시 눌러 주세요.");
  return payload;
}

/** 물어볼 것이 생겼으면 채팅을 다시 읽는다. 답변을 받는 중이면 채팅의 정기 새로고침에 맡긴다. */
export async function checkHomeAsksNow() {
  const { changed, tidied } = await postHomeAsk({ action: "check" });
  if (tidied) {
    window.dispatchEvent(new CustomEvent("olivia-calendar-updated"));
    window.dispatchEvent(new CustomEvent(HOME_STATUS_CHANGED_EVENT));
  }
  const chat = useOliviaConversationStore.getState();
  if (changed && !chat.isSending && !chat.isStreaming) await chat.refreshConversation();
}

export async function answerHomeAskCard(askId: string, answer: HomeAskAnswer, projectIds?: string[]) {
  await postHomeAsk({ action: "answer", askId, answer, ...(projectIds ? { projectIds } : {}) });
  window.dispatchEvent(new CustomEvent("olivia-calendar-updated"));
  window.dispatchEvent(new CustomEvent(HOME_STATUS_CHANGED_EVENT));
  await useOliviaConversationStore.getState().refreshConversation().catch(() => undefined);
}
