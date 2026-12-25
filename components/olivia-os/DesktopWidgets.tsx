"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, FileText, HardDrive, Images, LayoutPanelTop } from "lucide-react";
import { useHomeDashboardData, type HomeCalendarTask } from "@/components/dashboard/HomeDashboardData";
import OliviaChatDockTarget from "@/components/olivia/OliviaChatDockTarget";
import type { StatusPanelEntry } from "@/lib/system-status/panelTypes";
import { useMacStudioCheck } from "@/lib/remote-jobs/useMacStudioCheck";
import { useDesktopAppLauncher } from "./useDesktopAppLauncher";
import { resolveOliviaAppRoute } from "./registry/oliviaAppRegistry";
import { emitShellSelection } from "@/lib/olivia/desktop/shellSelection";
import { NAS_ASK_KIND, splitHomeEntries } from "@/lib/olivia/desktop/homeSections";
import { useOliviaRuntimeStatus } from "./OliviaRuntimeStatusProvider";
import { DailyWorkMemoCard } from "./DailyWorkMemoCard";
import { HomeScheduleSection } from "./HomeScheduleSection";
import { useHomeAsks } from "./useHomeAsks";
import { entryRowKey, mailRowKey, taskRowKey, useHomeConfirmActions, type HomeRowList } from "./useHomeConfirmActions";
import shell from "./OliviaDesktop.module.css";
import styles from "./DesktopHome.module.css";

export type HomeFilter = "all" | "document" | "media";
type SectionKey = "schedule" | "continue" | "confirm";

const SECTIONS_STORAGE_KEY = "olivia-home-sections-v1";
const DEFAULT_OPEN: Record<SectionKey, boolean> = { schedule: true, continue: true, confirm: false };
const CONTINUE_LIMIT = 5;

function dateHeading() {
  return new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "long" }).format(new Date());
}

function relativeTime(value?: string | null) {
  if (!value) return "최근";
  const days = Math.floor(Math.max(0, Date.now() - new Date(value).getTime()) / 86_400_000);
  if (days === 0) return "오늘";
  if (days === 1) return "어제";
  return `${days}일 전`;
}

function exactTime(value?: string | null) {
  return value ? new Date(value).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : undefined;
}

function entryKind(entry: StatusPanelEntry): Exclude<HomeFilter, "all"> {
  const value = `${entry.kind} ${entry.href ?? ""}`.toLowerCase();
  return /(photo|bridge|gallery|select|video|sorting|raw)/.test(value) ? "media" : "document";
}

function EntryIcon({ entry }: { entry: StatusPanelEntry }) {
  if (entryKind(entry) === "media") return <Images size={17} aria-hidden="true" />;
  if (/conti/.test(`${entry.kind} ${entry.href ?? ""}`)) return <LayoutPanelTop size={17} aria-hidden="true" />;
  return <FileText size={17} aria-hidden="true" />;
}

function useOpenSections() {
  const [open, setOpen] = useState(DEFAULT_OPEN);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(SECTIONS_STORAGE_KEY) || "null") as Partial<Record<SectionKey, unknown>> | null;
      if (!saved) return;
      setOpen((current) => {
        const next = { ...current };
        for (const key of Object.keys(DEFAULT_OPEN) as SectionKey[]) if (typeof saved[key] === "boolean") next[key] = saved[key];
        return next;
      });
    } catch (error) { console.warn("[home] 펼침 상태를 읽지 못해 기본값으로 보여줍니다.", error); }
  }, []);
  const toggle = (key: SectionKey) => {
    const next = { ...open, [key]: !open[key] };
    setOpen(next);
    try { localStorage.setItem(SECTIONS_STORAGE_KEY, JSON.stringify(next)); }
    catch (error) { console.warn("[home] 펼침 상태를 기억하지 못했습니다.", error); }
  };
  return { open, toggle };
}

function HomeSection({ id, title, badge, attention, preview, open, onToggle, children }: {
  id: SectionKey;
  title: string;
  badge: string;
  attention: boolean;
  preview: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className={styles.section}>
      <h2>
        <button type="button" className={styles.sectionHead} aria-expanded={open} aria-controls={`home-section-${id}`} onClick={onToggle}>
          <span className={styles.sectionTitle}>{title}</span>
          <span className={styles.badge} data-attention={attention || undefined}>{badge}</span>
          <span className={styles.preview}>{open ? "" : preview}</span>
          <span className={styles.toggle}>{open ? <>접기<ChevronUp size={14} aria-hidden="true" /></> : <>펼치기<ChevronDown size={14} aria-hidden="true" /></>}</span>
        </button>
      </h2>
      <div id={`home-section-${id}`} className={styles.sectionBody} hidden={!open}>{children}</div>
    </section>
  );
}

/** 한 줄과, 그 줄에서 누른 버튼이 실패했을 때의 이유. */
/** 칸 아래에 걸린 줄에서 눌러도 실패 이유가 잘리지 않게 한다. */
const showRowError = (node: HTMLParagraphElement | null) => node?.scrollIntoView({ block: "nearest" });

function HomeRow({ children, error }: { children: ReactNode; error?: string }) {
  return <div className={styles.item}><div className={styles.row}>{children}</div>{error ? <p ref={showRowError} role="alert" className={styles.rowError}>{error}</p> : null}</div>;
}

function OverdueRow({ task, error, onDone, onSkip }: { task: HomeCalendarTask; error?: string; onDone: () => void; onSkip: () => void }) {
  const date = task.date ? `${Number(task.date.slice(5, 7))}월 ${Number(task.date.slice(8, 10))}일` : "";
  return (
    <HomeRow error={error}>
      <span className={styles.rowText}><strong>{task.title}</strong><small>{[date, task.time?.slice(0, 5)].filter(Boolean).join(" ")} · 끝났는지 체크해 주세요</small></span>
      <button type="button" className={styles.outlineButton} aria-label={`${task.title} 끝남`} onClick={onDone}>끝남</button>
      <button type="button" className={styles.weakButton} aria-label={`${task.title} 안 했음`} onClick={onSkip}>안 했음</button>
    </HomeRow>
  );
}

export function DesktopWidgets({ windowMode = false, filter = "all" }: { windowMode?: boolean; filter?: HomeFilter }) {
  const { data, state } = useHomeDashboardData();
  const launchHref = useDesktopAppLauncher();
  const { data: panel, initialized: panelLoaded } = useOliviaRuntimeStatus();
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const { open, toggle } = useOpenSections();
  const rows = useHomeConfirmActions();
  const { reconnect, reconnectNas } = useMacStudioCheck();
  useHomeAsks();

  const { confirmations: allConfirmations, continueEntries: allContinue } = useMemo(() => splitHomeEntries(panel), [panel]);
  // 진행을 누른 폴더는 누른 목록의 그 자리에만 보여준다.
  const trackedIds = new Set(rows.photoRows.map(({ projectId }) => projectId));
  const shown = (entry: StatusPanelEntry) => !rows.hidden[entryRowKey(entry)] && !(entry.projectId && trackedIds.has(entry.projectId));
  const confirmations = allConfirmations.filter(shown);
  const continueEntries = allContinue.filter((entry) => (filter === "all" || entryKind(entry) === filter) && shown(entry)).slice(0, CONTINUE_LIMIT);
  const schedule = data?.todayTasks ?? [];
  const overdue = (data?.overdueTasks ?? []).filter((task) => !task.completed && !rows.hidden[taskRowKey(task)]);
  const overdueToday = schedule.filter((task) => overdue.some(({ id }) => id === task.id)).length;
  const mailing = (data?.mailing?.pending ?? []).filter(({ id }) => !rows.hidden[mailRowKey(id)]);
  const failedWork = rows.photoRows.filter(({ list, result }) => list === "confirm" && result.state === "failed");
  const confirmCount = overdue.length + confirmations.length + mailing.length + failedWork.length;
  const nextSchedule = schedule.find(({ completed }) => !completed) ?? schedule[0];
  const firstConfirmation = overdue[0]?.title ?? failedWork[0]?.entry.title ?? confirmations[0]?.title ?? (mailing[0] ? `${mailing[0].hospital_name || "메일"} 발송 대기` : "");
  const confirmLoading = !panelLoaded || state === "loading";
  const selectedEntry = continueEntries.find((entry) => entry.id === selectedEntryId) ?? continueEntries[0] ?? null;

  const openEntry = (entry: StatusPanelEntry) => {
    if (!entry.href) return;
    setSelectedEntryId(entry.id);
    launchHref(entry.href, entry.title, { clientId: entry.clientId ?? undefined, workflowRunId: entry.workflowRunId ?? undefined });
  };

  useEffect(() => {
    if (!selectedEntry) {
      emitShellSelection({ clear: true, sourceAppId: "home", sourceWindowId: "home" });
      return;
    }
    emitShellSelection({
      sourceAppId: "home",
      sourceWindowId: "home",
      itemId: selectedEntry.id,
      title: selectedEntry.title,
      subtitle: selectedEntry.detail || "이어서 확인하세요",
      next: selectedEntry.detail || "선택한 작업을 이어서 확인합니다.",
      href: selectedEntry.href,
      appId: selectedEntry.href ? resolveOliviaAppRoute(selectedEntry.href)?.app.id : undefined,
      context: {
        clientId: selectedEntry.clientId ?? undefined,
        workflowRunId: selectedEntry.workflowRunId ?? undefined,
        projectId: selectedEntry.workflowRunId ?? undefined,
        routeHref: selectedEntry.href ?? undefined,
        featureItemId: selectedEntry.id,
      },
      featureItemId: selectedEntry.id,
    });
  }, [selectedEntry]);

  const entryRow = (entry: StatusPanelEntry, list: HomeRowList, index: number) => {
    const endpoint = (prefix: string) => entry.actions?.find(({ id, kind }) => kind === "api" && id.startsWith(prefix))?.endpoint;
    const approveApproval = endpoint("approve-approval:");
    const rejectApproval = endpoint("reject-approval:");
    const photo = Boolean(entry.projectId && endpoint("approve:"));
    const button = (label: string, className: string, onClick: () => void) => (
      <button type="button" className={className} aria-label={`${entry.title} ${label}`} onClick={onClick}>{label}</button>
    );
    const closeNas = endpoint("nas-close:");
    if (entry.kind === NAS_ASK_KIND && closeNas) {
      return <HomeRow key={entryRowKey(entry)} error={rows.errors[entryRowKey(entry)] ?? (reconnect.phase === "failed" ? reconnect.text : undefined)}>
        <span className={styles.rowIcon}><HardDrive size={17} aria-hidden="true" /></span>
        <span className={styles.rowText}><strong>{entry.title}</strong><small role="status">{reconnect.phase === "running" || reconnect.phase === "done" ? reconnect.text : entry.detail}</small></span>
        <time title={exactTime(entry.createdAt)}>{relativeTime(entry.createdAt)}</time>
        <button type="button" className={styles.outlineButton} aria-label="NAS 다시 시도" disabled={reconnect.phase === "running"} onClick={() => void reconnectNas()}>다시 시도</button>
        <button type="button" className={styles.weakButton} aria-label="NAS 알림 닫기" onClick={() => void rows.runEntryAction(entry, closeNas)}>닫기</button>
      </HomeRow>;
    }
    return <HomeRow key={entryRowKey(entry)} error={rows.errors[entryRowKey(entry)]}>
      <button type="button" className={styles.rowMain} disabled={!entry.href} title={entry.href ? entry.title : "열 수 있는 화면이 없는 항목이에요"} onClick={() => openEntry(entry)}>
        <span className={styles.rowIcon}><EntryIcon entry={entry} /></span>
        <span className={styles.rowText}><strong>{entry.title}</strong><small>{entry.detail || "이어서 확인하세요"}</small></span>
        <time title={exactTime(entry.createdAt)}>{relativeTime(entry.createdAt)}</time>
      </button>
      {photo ? <>
        {button("진행", styles.outlineButton, () => void rows.startPhotoWork(entry, list, index, entry.actions?.some(({ label }) => label === "분류 시작") ? "분류" : "JPG정리"))}
        {button("이미 했음", styles.weakButton, () => void rows.completePhoto(entry))}
        {button("3일 뒤", styles.weakButton, () => void rows.deferPhoto(entry))}
      </> : approveApproval && rejectApproval ? <>
        {button("승인", styles.outlineButton, () => void rows.runEntryAction(entry, approveApproval))}
        {button("반려", styles.weakButton, () => void rows.runEntryAction(entry, rejectApproval))}
      </> : entry.href ? button("열기", styles.outlineButton, () => openEntry(entry)) : null}
    </HomeRow>;
  };

  /** 목록 사이의 원래 자리에 진행 막대를 끼워 넣는다. */
  const entryRows = (entries: StatusPanelEntry[], list: HomeRowList) => {
    const items = entries.map((entry, index) => entryRow(entry, list, index));
    for (const { projectId, entry, index, work, result } of rows.photoRows.filter((row) => row.list === list).sort((left, right) => left.index - right.index)) {
      const name = entry.title.split(" · ")[0];
      items.splice(Math.min(index, items.length), 0, <HomeRow key={`work:${projectId}`} error={rows.errors[entryRowKey(entry)]}>
        <span className={styles.rowIcon}><EntryIcon entry={entry} /></span>
        <span className={styles.rowText} role="status">
          <strong title={name}>{name}</strong>
          <small data-state={result.state}>{result.state === "running" ? result.text : result.state === "done" ? `${work} 완료` : `${work} 실패 · ${result.reason}`}</small>
          {result.state === "running" ? <span className={styles.gauge} role="progressbar" aria-label={`${name} ${work}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={result.percent ?? undefined}><i style={{ width: `${result.percent ?? 0}%` }} /></span> : null}
        </span>
        {result.state === "failed" ? <>
          <button type="button" className={styles.outlineButton} aria-label={`${name} 다시`} onClick={() => void rows.retryPhotoWork(projectId)}>다시</button>
          <button type="button" className={styles.weakButton} aria-label={`${name} 닫기`} onClick={() => rows.dropPhotoWork(projectId)}>닫기</button>
        </> : null}
      </HomeRow>);
    }
    return items;
  };

  return (
    <div className={styles.frame}>
    <main className={`${shell.homeWorkspace} ${windowMode ? shell.homeWorkspaceWindow : ""} ${styles.home}`}>
      <header className={`${shell.homeHeading} ${styles.heading}`}>
        <div><h1>오늘의 작업</h1><span>{dateHeading()} · 올리비아에게 말하거나, 올리비아의 질문에 답하세요.</span></div>
      </header>

      <div className={styles.layout}>
        <section className={styles.chatPane} aria-label="올리비아 채팅">
          <OliviaChatDockTarget id="desktop-home" priority={40} className={`${shell.appChatDock} ${styles.chat}`} />
        </section>

        <aside className={styles.sections} aria-label="오늘 할 일">
          <HomeSection id="schedule" title="오늘 일정" open={open.schedule} onToggle={() => toggle("schedule")}
            badge={state === "loading" ? "…" : overdueToday ? `${overdueToday} 미체크` : String(schedule.length)} attention={overdueToday > 0}
            preview={nextSchedule ? `${nextSchedule.time?.slice(0, 5) || "종일"} ${nextSchedule.title}` : state === "loading" ? "불러오는 중" : "예정된 일정 없음"}>
            <HomeScheduleSection />
          </HomeSection>

          <HomeSection id="continue" title="이어할 작업" open={open.continue} onToggle={() => toggle("continue")}
            badge={panelLoaded ? String(continueEntries.length) : "…"} attention={false}
            preview={continueEntries[0]?.title ?? (panelLoaded ? "이어할 작업 없음" : "불러오는 중")}>
            {!panelLoaded ? <p className={styles.empty}>작업을 불러오는 중이에요</p> : null}
            {panelLoaded && !panel ? <p className={styles.empty}>작업을 불러오지 못했어요.</p> : null}
            {panel && !continueEntries.length && !rows.photoRows.some(({ list }) => list === "continue") ? <p className={styles.empty}>최근 14일 안에 움직인 작업이 없습니다.</p> : null}
            {entryRows(continueEntries, "continue")}
          </HomeSection>

          <HomeSection id="confirm" title="대표님 확인" open={open.confirm} onToggle={() => toggle("confirm")}
            badge={confirmLoading ? "…" : String(confirmCount)} attention={confirmCount > 0}
            preview={firstConfirmation || (confirmLoading ? "불러오는 중" : "확인할 내용 없음")}>
            {confirmLoading ? <p className={styles.empty}>확인할 내용을 불러오는 중이에요</p> : null}
            {!confirmLoading && (!panel || !data) ? <p className={styles.empty}>{!panel && !data ? "확인할 내용을" : !panel ? "승인 대기를" : "지난 일정과 발송 대기를"} 불러오지 못했어요.</p> : null}
            {panel && data && !confirmCount && !rows.photoRows.some(({ list }) => list === "confirm") ? <p className={styles.empty}>지금 확인할 내용이 없습니다.</p> : null}
            {overdue.map((task) => <OverdueRow key={task.id} task={task} error={rows.errors[taskRowKey(task)]} onDone={() => void rows.completeTask(task)} onSkip={() => void rows.skipTask(task)} />)}
            {entryRows(confirmations, "confirm")}
            {mailing.map((mail) => (
              <HomeRow key={mail.id} error={rows.errors[mailRowKey(mail.id)]}>
                <span className={styles.rowText}><strong>{mail.hospital_name || "받는 곳 미정"}</strong><small>메일 발송 대기 · {mail.status === "ready" ? "보낼 준비됨" : "작성 중"}</small></span>
                <time title={exactTime(mail.created_at)}>{relativeTime(mail.created_at)}</time>
                <button type="button" className={styles.outlineButton} aria-label={`${mail.hospital_name || "메일"} 발송 대기 열기`} onClick={() => launchHref("/mailing", "메일 발송")}>열기</button>
                <button type="button" className={styles.weakButton} aria-label={`${mail.hospital_name || "메일"} 안 보냄`} title="발송 대기에서만 빼고 초안은 메일 화면에 남겨요" onClick={() => void rows.skipMail(mail.id)}>안 보냄</button>
              </HomeRow>
            ))}
          </HomeSection>
        </aside>
      </div>
      <DailyWorkMemoCard />
    </main>
    </div>
  );
}
