"use client";

import { useEffect, useRef, useState } from "react";
import { messageText } from "@/lib/olivia/v2/types";
import { useOliviaConversationStore } from "@/lib/store/useOliviaConversationStore";
import ui from "./MobileUi.module.css";

/** 채팅과 같은 경로로 보내고, 그 답을 지금 화면에서 바로 보여준다. */
export function useMobileAsk(onAnswered?: () => void) {
  const sendMessage = useOliviaConversationStore((state) => state.sendMessage);
  const isSending = useOliviaConversationStore((state) => state.isSending);
  const messages = useOliviaConversationStore((state) => state.messages);
  const [sentId, setSentId] = useState<string | null>(null);
  const answered = useRef(onAnswered);
  answered.current = onAnswered;

  const index = sentId ? messages.findIndex((message) => message.id === sentId || message.clientRequestId === sentId) : -1;
  const reply = index < 0 ? undefined : messages.slice(index + 1).find(({ role }) => role === "assistant");
  const finished = Boolean(reply && reply.status !== "streaming" && !isSending);
  useEffect(() => { if (finished) answered.current?.(); }, [finished, reply?.id]);

  return {
    busy: isSending,
    waiting: Boolean(sentId) && !finished,
    question: index < 0 ? "" : messages[index].content,
    reply,
    send: (text: string) => {
      const before = useOliviaConversationStore.getState().messages.length;
      void sendMessage(text);
      setSentId(useOliviaConversationStore.getState().messages[before]?.id ?? null);
    },
    close: () => setSentId(null),
  };
}

export function MobileAskReply({ ask, onOpenChat }: { ask: ReturnType<typeof useMobileAsk>; onOpenChat: () => void }) {
  const approveAction = useOliviaConversationStore((state) => state.approveAction);
  const cancelApproval = useOliviaConversationStore((state) => state.cancelApproval);
  const [busy, setBusy] = useState(false);
  if (!ask.question) return null;
  const text = ask.reply ? messageText(ask.reply) : "";
  const approval = ask.reply?.blocks.find((block) => block.type === "approval");
  const failure = ask.reply?.blocks.find((block) => block.type === "error");
  const pending = approval && (!approval.state || approval.state === "pending");
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try { await action(); } finally { setBusy(false); }
  };
  return <section className={ui.card} data-tone={failure ? "fail" : undefined} aria-live="polite" aria-label="올리비아의 답">
    <div className={ui.cardText}>
      <span>{ask.question}</span>
      <strong style={{ fontWeight: 400, whiteSpace: "pre-line" }}>{failure?.message || text || (approval ? approval.summary : ask.waiting ? "처리하는 중이에요…" : "채팅에서 답을 확인해 주세요.")}</strong>
      {approval && !pending ? <span>{approval.state === "approved" ? "✓ 처리했어요" : approval.state === "cancelled" ? "취소했어요" : "처리하지 못했어요"}</span> : null}
    </div>
    <div className={ui.actions}>
      {approval && pending ? <>
        <button type="button" className={ui.buttonMain} disabled={busy} onClick={() => void run(() => approveAction(approval.approvalId, approval.toolName, approval.toolInput))}>{busy ? "처리 중…" : approval.confirmLabel}</button>
        <button type="button" className={ui.button} disabled={busy} onClick={() => void run(() => cancelApproval(approval.approvalId))}>취소</button>
      </> : <button type="button" className={ui.button} disabled={ask.waiting} onClick={ask.close}>닫기</button>}
      <button type="button" className={ui.button} onClick={onOpenChat}>채팅에서 이어서 하기</button>
    </div>
  </section>;
}
