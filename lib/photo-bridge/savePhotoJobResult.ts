"use client";

import { useOliviaConversationStore } from "@/lib/store/useOliviaConversationStore";

export type PhotoJobResultState = "done" | "error" | "cancelled";

const saved = new Set<string>();

/** 이 브라우저에서 끝난 사진 작업의 결과를 채팅 기록에 남긴다. 같은 작업은 한 번만 남는다. */
export async function savePhotoJobResult(result: { jobId: string; label: string; state: PhotoJobResultState; text: string }) {
  const key = `${result.jobId}:${result.state}`;
  if (saved.has(key)) return;
  saved.add(key);
  try {
    const response = await fetch("/api/olivia/job-results", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(result),
    });
    if (!response.ok) throw new Error(`결과 저장 실패 (${response.status})`);
    await useOliviaConversationStore.getState().refreshConversation();
  } catch (error) {
    saved.delete(key);
    console.error("[OLIVIA] 작업 결과를 채팅에 남기지 못했습니다.", error);
  }
}
