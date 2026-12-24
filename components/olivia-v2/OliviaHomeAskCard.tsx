"use client";

import { useState } from "react";
import { answerHomeAskCard } from "@/lib/olivia/homeAskClient";
import type { HomeAskAnswer } from "@/lib/olivia/homeAsks";
import type { HomeAskBlock } from "@/lib/olivia/v2/types";

function scheduleWhen(date: string, time: string | null) {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
  const label = date === day(0) ? "오늘" : date === day(-1) ? "어제" : `${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일`;
  if (!time) return label;
  const [hour, minute] = time.split(":").map(Number);
  return `${label} ${hour}시${minute ? ` ${minute}분` : ""}`;
}

const CLOSED_TEXT = { done: "답변했어요", later: "나중에 하기로 했어요", expired: "지금은 답하지 않아도 돼요" } as const;

export function OliviaHomeAskCard({ block }: { block: HomeAskBlock }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<string[] | null>(null);
  const pending = block.state === "pending";
  const projects = block.kind === "jpg_approval" ? block.projects : [];
  const chosen = projects.filter(({ id }) => picked?.includes(id));

  const answer = async (value: HomeAskAnswer, projectIds?: string[]) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await answerHomeAskCard(block.askId, value, projectIds);
      setPicked(null);
    } catch (answerError) {
      setError(answerError instanceof Error ? answerError.message : "처리하지 못했어요. 다시 눌러 주세요.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="olivia-approval-card" data-home-ask={block.kind} data-state={block.state} aria-busy={busy}>
      {block.kind === "schedule_overdue" ? <>
        <strong>대표님, {scheduleWhen(block.date, block.time)} {block.title} 끝나셨나요?</strong>
        {pending ? <span>일정 시간이 지났는데 아직 체크되지 않았어요.</span> : null}
      </> : <>
        <strong>JPG정리 승인 대기 {projects.length}건이 있어요. {pending ? "한 번에 진행할까요?" : ""}</strong>
        {picked ? projects.map(({ id, name }) => (
          <label key={id}>
            <input type="checkbox" checked={picked.includes(id)} disabled={busy}
              onChange={(event) => setPicked(event.target.checked ? [...picked, id] : picked.filter((value) => value !== id))} />
            {name}
          </label>
        )) : <span>{projects.map(({ name }) => name).join(", ")}</span>}
      </>}
      {pending && (error || block.error) ? <span role="alert">{error || block.error}</span> : null}
      {!pending ? <span>{CLOSED_TEXT[block.state as keyof typeof CLOSED_TEXT]}</span>
        : block.kind === "schedule_overdue" ? (
          <div className="olivia-approval-card__actions">
            <button type="button" disabled={busy} onClick={() => void answer("done")}>{busy ? "처리 중…" : "끝남"}</button>
            <button type="button" disabled={busy} onClick={() => void answer("later")}>아직</button>
          </div>
        ) : picked ? (
          <div className="olivia-approval-card__actions">
            <button type="button" disabled={busy || !chosen.length} onClick={() => void answer("approve", chosen.map(({ id }) => id))}>
              {busy ? "시작하는 중…" : chosen.length ? `선택한 ${chosen.length}건 진행` : "진행할 폴더를 골라 주세요"}
            </button>
            <button type="button" disabled={busy} onClick={() => setPicked(null)}>돌아가기</button>
          </div>
        ) : (
          <div className="olivia-approval-card__actions">
            <button type="button" disabled={busy} onClick={() => void answer("approve")}>{busy ? "시작하는 중…" : "모두 진행"}</button>
            <button type="button" disabled={busy} onClick={() => setPicked([])}>골라서</button>
            <button type="button" disabled={busy} onClick={() => void answer("later")}>나중에</button>
          </div>
        )}
    </div>
  );
}
