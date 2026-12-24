"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, FileText, Images, LayoutPanelTop } from "lucide-react";
import { useHomeDashboardData, type HomeCalendarTask } from "@/components/dashboard/HomeDashboardData";
import OliviaChatDockTarget from "@/components/olivia/OliviaChatDockTarget";
import type { StatusPanelEntry } from "@/lib/system-status/panelTypes";
import { useDesktopAppLauncher } from "./useDesktopAppLauncher";
import { resolveOliviaAppRoute } from "./registry/oliviaAppRegistry";
import { emitShellSelection } from "@/lib/olivia/desktop/shellSelection";
import { splitHomeEntries } from "@/lib/olivia/desktop/homeSections";
import { checkHomeAsksNow } from "@/lib/olivia/homeAskClient";
import { useOliviaRuntimeStatus } from "./OliviaRuntimeStatusProvider";
import { DailyWorkMemoCard } from "./DailyWorkMemoCard";
import { HomeScheduleSection } from "./HomeScheduleSection";
import { useHomeAsks } from "./useHomeAsks";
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

/** 승인 대기 줄에서 화면 이동 없이 기존 승인 API를 부르고, 실제 응답만 알린다. */
function useApproveEntry() {
  const { refresh } = useOliviaRuntimeStatus();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const approve = async (entry: StatusPanelEntry, endpoint: string) => {
    if (busyId) return;
    setBusyId(entry.id);
    setNotice(null);
    try {
      const response = await fetch(endpoint, { method: "POST" });
      const result = await response.json().catch(() => null) as { ok?: boolean; error?: string; idempotent?: boolean; project?: { project_name?: string } } | null;
      if (!response.ok || !result?.ok) throw new Error(result?.error || "진행하지 못했어요.");
      const work = entry.kind === "photo_second_approval" ? "분류" : "JPG정리";
      setNotice({ text: `${result.project?.project_name || entry.title} — ${work}${result.idempotent ? "는 이미 진행 중이에요" : "를 시작했어요"}`, failed: false });
      await refresh({ force: true });
      void checkHomeAsksNow().catch((error) => { console.error("[home] 채팅 질문 갱신 실패", error); });
    } catch (error) {
      setNotice({ text: `${entry.title} — ${error instanceof Error ? error.message : "진행하지 못했어요."}`, failed: true });
    } finally {
      setBusyId(null);
    }
  };
  return { busyId, notice, approve };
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

function OverdueRow({ task }: { task: HomeCalendarTask }) {
  const { savingTaskIds, setTaskCompleted } = useHomeDashboardData();
  const saving = savingTaskIds.has(task.id);
  const date = task.date ? `${Number(task.date.slice(5, 7))}월 ${Number(task.date.slice(8, 10))}일` : "";
  return (
    <div className={styles.row}>
      <span className={styles.rowText}><strong>{task.title}</strong><small>{[date, task.time?.slice(0, 5)].filter(Boolean).join(" ")} · 끝났는지 체크해 주세요</small></span>
      <button type="button" className={styles.outlineButton} disabled={saving} onClick={() => void setTaskCompleted(task.id, true)}>{saving ? "저장 중…" : "끝남"}</button>
    </div>
  );
}

export function DesktopWidgets({ windowMode = false, filter = "all" }: { windowMode?: boolean; filter?: HomeFilter }) {
  const { data, state } = useHomeDashboardData();
  const launchHref = useDesktopAppLauncher();
  const { data: panel, initialized: panelLoaded } = useOliviaRuntimeStatus();
  const [selectedEntryId, setSelectedEntryId] = useState<string | null>(null);
  const { open, toggle } = useOpenSections();
  const { busyId, notice, approve } = useApproveEntry();
  useHomeAsks();

  const { confirmations, continueEntries: allContinue } = useMemo(() => splitHomeEntries(panel), [panel]);
  const continueEntries = useMemo(
    () => allContinue.filter((entry) => filter === "all" || entryKind(entry) === filter).slice(0, CONTINUE_LIMIT),
    [allContinue, filter],
  );
  const schedule = data?.todayTasks ?? [];
  const overdue = (data?.overdueTasks ?? []).filter(({ completed }) => !completed);
  const overdueToday = schedule.filter((task) => overdue.some(({ id }) => id === task.id)).length;
  const mailing = data?.mailing?.pending ?? [];
  const confirmCount = overdue.length + confirmations.length + mailing.length;
  const nextSchedule = schedule.find(({ completed }) => !completed) ?? schedule[0];
  const firstConfirmation = overdue[0]?.title ?? confirmations[0]?.title ?? (mailing[0] ? `${mailing[0].hospital_name || "메일"} 발송 대기` : "");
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

  const entryRow = (entry: StatusPanelEntry) => {
    const approval = entry.actions?.find(({ id, kind }) => kind === "api" && id.startsWith("approve:"))?.endpoint;
    return <div key={entry.id} className={styles.row}>
      <button type="button" className={styles.rowMain} disabled={!entry.href} title={entry.href ? undefined : "열 수 있는 화면이 없는 항목이에요"} onClick={() => openEntry(entry)}>
        <span className={styles.rowIcon}><EntryIcon entry={entry} /></span>
        <span className={styles.rowText}><strong>{entry.title}</strong><small>{entry.detail || "이어서 확인하세요"}</small></span>
        <time title={exactTime(entry.createdAt)}>{relativeTime(entry.createdAt)}</time>
      </button>
      {approval ? (
        <button type="button" className={styles.outlineButton} aria-label={`${entry.title} 진행`} disabled={busyId !== null} onClick={() => void approve(entry, approval)}>{busyId === entry.id ? "시작하는 중…" : "진행"}</button>
      ) : entry.href ? <button type="button" className={styles.outlineButton} aria-label={`${entry.title} 열기`} onClick={() => openEntry(entry)}>열기</button> : null}
    </div>;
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
            {panel && !continueEntries.length ? <p className={styles.empty}>최근 14일 안에 움직인 작업이 없습니다.</p> : null}
            {continueEntries.map(entryRow)}
          </HomeSection>

          <HomeSection id="confirm" title="대표님 확인" open={open.confirm} onToggle={() => toggle("confirm")}
            badge={confirmLoading ? "…" : String(confirmCount)} attention={confirmCount > 0}
            preview={firstConfirmation || (confirmLoading ? "불러오는 중" : "확인할 내용 없음")}>
            {confirmLoading ? <p className={styles.empty}>확인할 내용을 불러오는 중이에요</p> : null}
            {!confirmLoading && (!panel || !data) ? <p className={styles.empty}>{!panel && !data ? "확인할 내용을" : !panel ? "승인 대기를" : "지난 일정과 발송 대기를"} 불러오지 못했어요.</p> : null}
            {panel && data && !confirmCount ? <p className={styles.empty}>지금 확인할 내용이 없습니다.</p> : null}
            {notice ? <p role={notice.failed ? "alert" : "status"} className={notice.failed ? styles.error : styles.notice}>{notice.text}</p> : null}
            {overdue.map((task) => <OverdueRow key={task.id} task={task} />)}
            {confirmations.map(entryRow)}
            {mailing.map((mail) => (
              <div key={mail.id} className={styles.row}>
                <span className={styles.rowText}><strong>{mail.hospital_name || "받는 곳 미정"}</strong><small>메일 발송 대기 · {mail.status === "ready" ? "보낼 준비됨" : "작성 중"}</small></span>
                <time title={exactTime(mail.created_at)}>{relativeTime(mail.created_at)}</time>
                <button type="button" className={styles.outlineButton} aria-label={`${mail.hospital_name || "메일"} 발송 대기 열기`} onClick={() => launchHref("/mailing", "메일 발송")}>열기</button>
              </div>
            ))}
          </HomeSection>
        </aside>
      </div>
      <DailyWorkMemoCard />
    </main>
    </div>
  );
}
