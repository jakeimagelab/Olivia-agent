"use client";

import { useState, type ReactNode } from "react";
import { Check, X } from "lucide-react";
import { entryRowKey, mailRowKey, taskRowKey } from "@/components/olivia-os/useHomeConfirmActions";
import { useHomeDashboardData, type HomeCalendarTask } from "@/components/dashboard/HomeDashboardData";
import { NAS_ASK_KIND } from "@/lib/olivia/desktop/homeSections";
import { useMacStudioCheck } from "@/lib/remote-jobs/useMacStudioCheck";
import type { StatusPanelEntry } from "@/lib/system-status/panelTypes";
import MobileBottomSheet from "./MobileBottomSheet";
import { MobileUndoStrip } from "./MobileUndo";
import { MobileTabs, MobileWorkProblem, MobileWorkRows } from "./MobileWork";
import { todayWorkRows, useMobileWork } from "./MobileWorkProvider";
import type { MobileConfirm } from "./useMobileConfirm";
import ui from "./MobileUi.module.css";

export type ConfirmTab = "schedule" | "confirm" | "work";

export function relativeDay(value?: string | null) {
  if (!value) return "";
  const days = Math.floor(Math.max(0, Date.now() - new Date(value).getTime()) / 86_400_000);
  return days === 0 ? "오늘" : days === 1 ? "어제" : `${days}일 전`;
}

export function ConfirmCard({ title, detail, when, error, tone, actions, children }: { title: string; detail?: string; when?: string; error?: string; tone?: "warn" | "fail"; actions?: ReactNode; children?: ReactNode }) {
  return <article className={ui.card} data-tone={tone}>
    <div className={ui.cardHead}><div className={ui.cardText}><strong>{title}</strong>{detail ? <span>{detail}</span> : null}</div>{when ? <time className={ui.when}>{when}</time> : null}</div>
    {children}
    {error ? <p className={ui.error} role="alert">{error}</p> : null}
    {actions ? <div className={ui.actions}>{actions}</div> : null}
  </article>;
}

/** 지난 일정 한 장. 일정 화면과 확인 시트가 함께 쓴다. */
export function OverdueCard({ task, confirm }: { task: HomeCalendarTask; confirm: MobileConfirm }) {
  const date = task.date ? `${Number(task.date.slice(5, 7))}월 ${Number(task.date.slice(8, 10))}일` : "";
  return <ConfirmCard title={task.title} detail="시간이 지났어요. 끝났나요?" when={[date, task.time?.slice(0, 5)].filter(Boolean).join(" ")} error={confirm.rows.errors[taskRowKey(task)]} actions={<>
    <button type="button" className={ui.buttonMain} aria-label={`${task.title} 끝남`} onClick={() => void confirm.finishTask(task, true)}>끝남</button>
    <button type="button" className={ui.button} aria-label={`${task.title} 안 했음`} onClick={() => void confirm.finishTask(task, false)}>안 했음</button>
  </>} />;
}

/** [진행]을 누른 폴더의 진행 막대. 끝나면 잠시 뒤 빠진다. */
export function PhotoWorkCard({ row, confirm }: { row: MobileConfirm["photoRows"][number]; confirm: MobileConfirm }) {
  const { projectId, entry, work, result } = row;
  const name = entry.title.split(" · ")[0];
  return <ConfirmCard title={name} tone={result.state === "failed" ? "fail" : undefined}
    detail={result.state === "running" ? result.text : result.state === "done" ? `✓ ${work} 완료` : `${work} 실패 · ${result.reason}`}
    error={confirm.rows.errors[entryRowKey(entry)]}
    actions={result.state === "failed" ? <>
      <button type="button" className={ui.buttonMain} onClick={() => confirm.retryPhoto(projectId, entry)}>다시 하기</button>
      <button type="button" className={ui.button} onClick={() => confirm.rows.dropPhotoWork(projectId)}>닫기</button>
    </> : undefined}>
    {result.state === "running" ? <span className={ui.bar} data-waiting={result.percent === null || undefined} role="progressbar" aria-label={`${name} ${work}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={result.percent ?? undefined}><i style={result.percent === null ? undefined : { width: `${result.percent}%` }} /></span> : null}
  </ConfirmCard>;
}

export function MobileConfirmList({ confirm, onOpenMail }: { confirm: MobileConfirm; onOpenMail: (id: string) => void }) {
  const { rows, confirmations, overdue, mailing, photoRows, loading, failedToLoad } = confirm;
  const { reconnect, reconnectNas } = useMacStudioCheck();
  const entryCard = (entry: StatusPanelEntry, index: number) => {
    const endpoint = (prefix: string) => entry.actions?.find(({ id, kind }) => kind === "api" && id.startsWith(prefix))?.endpoint;
    const approve = endpoint("approve-approval:");
    const reject = endpoint("reject-approval:");
    const closeNas = endpoint("nas-close:");
    if (entry.kind === NAS_ASK_KIND && closeNas) {
      return <ConfirmCard key={entryRowKey(entry)} title={entry.title} detail={reconnect.phase === "running" || reconnect.phase === "done" ? reconnect.text : entry.detail}
        when={relativeDay(entry.createdAt)} error={rows.errors[entryRowKey(entry)] ?? (reconnect.phase === "failed" ? reconnect.text : undefined)} actions={<>
          <button type="button" className={ui.buttonMain} disabled={reconnect.phase === "running"} onClick={() => void reconnectNas()}>다시 시도</button>
          <button type="button" className={ui.button} aria-label="NAS 알림 닫기" onClick={() => void confirm.closeNasAsk(entry, closeNas)}>닫기</button>
        </>} />;
    }
    const work = entry.actions?.some(({ label }) => label === "분류 시작") ? "분류" as const : "JPG정리" as const;
    return <ConfirmCard key={entryRowKey(entry)} title={entry.title} detail={entry.detail} when={relativeDay(entry.createdAt)} error={rows.errors[entryRowKey(entry)]}
      actions={entry.projectId && endpoint("approve:") ? <>
        <button type="button" className={ui.buttonMain} aria-label={`${entry.title} ${work} 진행`} onClick={() => confirm.startPhoto(entry, index, work)}>{work} 진행</button>
        <button type="button" className={ui.button} aria-label={`${entry.title} 이미 했음`} onClick={() => void confirm.finishPhoto(entry, true)}>이미 했음</button>
        <button type="button" className={ui.button} aria-label={`${entry.title} 3일 뒤`} onClick={() => void confirm.finishPhoto(entry, false)}>3일 뒤</button>
      </> : approve && reject ? <>
        <button type="button" className={ui.buttonMain} aria-label={`${entry.title} 승인`} onClick={() => void confirm.decide(entry, approve, true)}>승인</button>
        <button type="button" className={ui.button} aria-label={`${entry.title} 반려`} onClick={() => void confirm.decide(entry, reject, false)}>반려</button>
      </> : undefined} />;
  };
  const cards = confirmations.map(entryCard);
  for (const row of [...photoRows].sort((left, right) => left.index - right.index)) {
    cards.splice(Math.min(row.index, cards.length), 0, <PhotoWorkCard key={`work:${row.projectId}`} row={row} confirm={confirm} />);
  }
  const empty = !cards.length && !overdue.length && !mailing.length;
  return <>
    {loading ? <p className={ui.empty} role="status">확인할 내용을 불러오는 중이에요</p> : null}
    {failedToLoad ? <div className={ui.card} data-tone="fail"><p className={ui.error} role="alert">확인할 내용을 다 불러오지 못했어요.</p><button type="button" className={ui.button} onClick={confirm.refresh}>다시 불러오기</button></div> : null}
    {!loading && !failedToLoad && empty ? <p className={ui.empty}>지금 확인할 것이 없어요</p> : null}
    {overdue.map((task) => <OverdueCard key={task.id} task={task} confirm={confirm} />)}
    {cards}
    {mailing.map((mail) => <ConfirmCard key={mail.id} title={mail.hospital_name || "받는 곳 미정"} detail={`메일 발송 대기 · ${mail.status === "ready" ? "보낼 준비됨" : "작성 중"}`} when={relativeDay(mail.created_at)} error={rows.errors[mailRowKey(mail.id)]} actions={<>
      <button type="button" className={ui.buttonMain} aria-label={`${mail.hospital_name || "메일"} 열기`} onClick={() => onOpenMail(mail.id)}>열기</button>
      <button type="button" className={ui.button} aria-label={`${mail.hospital_name || "메일"} 안 보냄`} onClick={() => void confirm.skipMail(mail)}>안 보냄</button>
    </>} />)}
  </>;
}

function ScheduleList({ confirm, onOpenCalendar }: { confirm: MobileConfirm; onOpenCalendar: () => void }) {
  const { savingTaskIds, setTaskCompleted, error, data } = useHomeDashboardData();
  const { schedule, scheduleState } = confirm;
  return <>
    {scheduleState === "loading" ? <p className={ui.empty} role="status">일정을 불러오는 중이에요</p> : null}
    {scheduleState === "error" ? <p className={ui.empty}>일정을 불러오지 못했어요</p> : null}
    {data && !schedule.length ? <p className={ui.empty}>오늘 예정된 일정이 없어요</p> : null}
    {schedule.length ? <div className={ui.rows}>{schedule.map((task) => (
      <button type="button" key={task.id} className={ui.row} aria-pressed={task.completed} disabled={savingTaskIds.has(task.id)} onClick={() => void setTaskCompleted(task.id, !task.completed)}>
        <span className={ui.checkBox} aria-hidden="true">{task.completed ? <Check size={16} strokeWidth={3} /> : null}</span>
        <span className={ui.rowText}>{task.title}{task.location ? <small>{task.location}</small> : null}</span>
        <time>{task.time?.slice(0, 5) || "종일"}</time>
      </button>
    ))}</div> : null}
    {data && error ? <p className={ui.error} role="alert">{error}</p> : null}
    <button type="button" className={ui.button} onClick={onOpenCalendar}>일정 화면에서 보기</button>
  </>;
}

export default function MobileConfirmSheet({ tab: initialTab, confirm, onClose, onOpenCalendar, onOpenMail }: {
  tab: ConfirmTab;
  confirm: MobileConfirm;
  onClose: () => void;
  onOpenCalendar: () => void;
  onOpenMail: (id: string) => void;
}) {
  const [tab, setTab] = useState(initialTab);
  const { memo, calendar, previousCalendarChecks } = useMobileWork();
  const work = memo ? todayWorkRows(memo, calendar?.tasks, previousCalendarChecks) : [];
  return <MobileBottomSheet open tall title="대표님 확인" onClose={onClose} closeLabel={<><X size={17} aria-hidden="true" />닫기</>}>
    <MobileTabs label="확인 나누기" value={tab} onChange={setTab} tabs={[
      { id: "schedule", label: `일정 ${confirm.scheduleState === "loading" ? "…" : confirm.schedule.length}` },
      { id: "confirm", label: `확인 ${confirm.loading ? "…" : confirm.count}` },
      { id: "work", label: `업무 ${memo ? work.filter(({ done }) => !done).length : "…"}` },
    ]} />
    <div className={ui.sheetBody}>
      {tab === "confirm" ? <MobileConfirmList confirm={confirm} onOpenMail={onOpenMail} />
        : tab === "schedule" ? <ScheduleList confirm={confirm} onOpenCalendar={onOpenCalendar} />
          : <><MobileWorkProblem />{memo ? <MobileWorkRows rows={work} empty="오늘 할 일이 없어요" /> : null}</>}
    </div>
    <MobileUndoStrip />
  </MobileBottomSheet>;
}
