"use client";

import { useEffect, useRef, useState } from "react";
import { useDesktopAppLauncher } from "@/components/olivia-os/useDesktopAppLauncher";
import { summarizeNames } from "@/lib/olivia/desktop/homeSections";
import { answerHomeAskCard } from "@/lib/olivia/homeAskClient";
import type { HomeAskAnswer } from "@/lib/olivia/homeAsks";
import type { HomeAskBlock } from "@/lib/olivia/v2/types";
import { PHOTO_PROJECTS_LABEL } from "@/lib/person-select/types";
import { useOliviaChatDockStore } from "@/lib/store/useOliviaChatDockStore";
import styles from "./OliviaHomeAskCard.module.css";

const LIST_PAGE = 10;

function scheduleWhen(date: string, time: string | null, mobile?: boolean) {
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
  const label = date === day(0) ? "오늘" : date === day(-1) ? "어제" : mobile && date === day(-2) ? "그제" : `${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일`;
  if (!time) return label;
  const [hour, minute] = time.split(":").map(Number);
  return `${label} ${hour}시${minute ? ` ${minute}분` : ""}`;
}

/** 답했거나 다른 곳에서 처리된 질문은 결과 한 줄이 있을 때만 대화에 남긴다. */
export function isHomeAskHidden(block: HomeAskBlock) {
  return block.state !== "pending" && !block.result;
}

export function OliviaHomeAskCard({ block, mobile = false }: { block: HomeAskBlock; mobile?: boolean }) {
  const launchHref = useDesktopAppLauncher();
  const inDesktop = useOliviaChatDockStore((state) => Boolean(state.activeDockId?.startsWith("desktop")));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [listOpen, setListOpen] = useState(false);
  const [visible, setVisible] = useState(LIST_PAGE);
  const [picked, setPicked] = useState<string[]>([]);
  const askRef = useRef<HTMLDivElement>(null);

  // 펼친 목록이 채팅 칸 아래로 가려지면 질문과 목록이 함께 보이게 올린다.
  useEffect(() => { if (listOpen) askRef.current?.scrollIntoView({ block: "nearest" }); }, [listOpen]);

  if (block.state !== "pending") {
    return <p className={styles.result} data-home-ask={block.kind} data-state={block.state}>{block.result}</p>;
  }

  const projects = block.kind === "schedule_overdue" ? [] : block.projects;
  const chosen = projects.filter(({ id }) => picked.includes(id));
  const picking = block.kind === "jpg_approval";

  const answer = async (value: HomeAskAnswer, projectIds?: string[]) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await answerHomeAskCard(block.askId, value, projectIds);
      setListOpen(false);
      setPicked([]);
    } catch (answerError) {
      setError(answerError instanceof Error ? answerError.message : "처리하지 못했어요. 다시 눌러 주세요.");
    } finally {
      setBusy(false);
    }
  };

  const button = (label: string, onClick: () => void, options: { primary?: boolean; expanded?: boolean; disabled?: boolean } = {}) => (
    <button type="button" className={options.primary ? styles.primary : styles.secondary} disabled={busy || options.disabled}
      aria-expanded={options.expanded} onClick={onClick}>{label}</button>
  );

  return (
    <div ref={askRef} className={styles.ask} data-home-ask={block.kind} data-state="pending" aria-busy={busy}>
      <div className={styles.bubble}>
        {block.kind === "schedule_overdue" ? <>
          <p>대표님, {scheduleWhen(block.date, block.time, mobile)} <strong>{block.title}</strong> 끝나셨나요?</p>
          <small>일정 시간이 지났는데 아직 체크되지 않았어요</small>
        </> : <>
          {picking
            ? <p><strong>JPG정리 승인 대기 {projects.length}건</strong>이 있어요. 한 번에 진행할까요?</p>
            : <p><strong>오래된 승인 대기 {projects.length}건</strong> — 정리할까요?</p>}
          <small>{picking ? "" : "30일 넘게 그대로예요 · "}{summarizeNames(projects.map(({ name }) => name))}</small>
        </>}
        {error || block.error ? <small role="alert" className={styles.error}>{error || block.error}</small> : null}
        <div className={styles.actions}>
          {block.kind === "schedule_overdue" ? <>
            {button(busy ? "처리 중…" : "끝남", () => void answer("done"), { primary: true })}
            {mobile ? button("안 했음", () => void answer("not_done")) : button("아직", () => void answer("later"))}
          </> : picking ? <>
            {button(busy ? "시작하는 중…" : "모두 진행", () => void answer("approve"), { primary: true })}
            {button("골라서", () => setListOpen(!listOpen), { expanded: listOpen })}
            {button("나중에", () => void answer("later"))}
          </> : <>
            {button(busy ? "보관하는 중…" : "보관 처리", () => void answer("archive"), { primary: true })}
            {button("목록 보기", () => setListOpen(!listOpen), { expanded: listOpen })}
          </>}
        </div>
      </div>

      {listOpen && projects.length ? (
        <div className={styles.list} role="group" aria-label={picking ? "진행할 폴더 고르기" : "오래된 승인 대기 목록"}>
          <ul>
            {projects.slice(0, visible).map(({ id, name }) => (
              <li key={id}>{picking ? (
                <label>
                  <input type="checkbox" checked={picked.includes(id)} disabled={busy}
                    onChange={(event) => setPicked(event.target.checked ? [...picked, id] : picked.filter((value) => value !== id))} />
                  <span>{name}</span>
                </label>
              ) : <span>{name}</span>}</li>
            ))}
          </ul>
          <div className={styles.actions}>
            {picking ? button(chosen.length ? `선택한 ${chosen.length}건 진행` : "진행할 폴더를 골라 주세요",
              () => void answer("approve", chosen.map(({ id }) => id)), { primary: true, disabled: !chosen.length }) : null}
            {visible < projects.length ? button(`${Math.min(LIST_PAGE, projects.length - visible)}개 더 보기 (${projects.length - visible}개 남음)`, () => setVisible(visible + LIST_PAGE)) : null}
            {picking ? null : (
              <a className={styles.secondary} href="/person-select" onClick={(event) => {
                if (!inDesktop) return;
                event.preventDefault();
                launchHref("/person-select");
              }}>{PHOTO_PROJECTS_LABEL} 열기</a>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
