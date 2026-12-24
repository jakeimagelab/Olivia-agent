"use client";

import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  CalendarDays,
  ChevronRight,
  FileText,
  FolderOpen,
  History,
  House,
  Images,
  LayoutGrid,
  Maximize,
  SlidersHorizontal,
  UsersRound,
  X,
  type LucideIcon,
} from "lucide-react";
import OliviaChatDockTarget from "@/components/olivia/OliviaChatDockTarget";
import { useOliviaDesktopStore, type WindowContext } from "@/lib/store/useOliviaDesktopStore";
import { useDesktopAppLauncher } from "./useDesktopAppLauncher";
import { getOliviaApp } from "./registry/oliviaAppRegistry";
import { withWindowContextScope } from "@/lib/olivia/desktop/windowContext";
import type { ShellSelection, ShellSelectionEventDetail } from "@/lib/olivia/desktop/shellSelection";
import type { StatusPanelEntry } from "@/lib/system-status/panelTypes";
import { useOliviaContextStore } from "@/lib/store/oliviaContextStore";
import { useOliviaRuntimeStatus } from "./OliviaRuntimeStatusProvider";
import { useDesktopCaseData } from "./useDesktopCaseData";
import { DesktopAppChatPanel } from "./DesktopAppChatPanel";
import { DesktopHeaderSlots } from "./DesktopTopBar";
import { TodayWindowContent } from "./adapters/TodayWindowContent";
import type { HomeFilter } from "./DesktopWidgets";
import styles from "./OliviaDesktop.module.css";
type ShellTab = {
  key: string;
  label: string;
  subtitle?: string;
  icon: LucideIcon;
  href?: string;
  context?: WindowContext;
};

const DEDICATED_INSPECTOR_APPS = new Set(["olivia-bridge"]);
const DEFAULT_CLOSED_PANEL_APPS = new Set(["home", "olivia-bridge", "quote"]);
const APP_LABELS: Record<string, string> = {
  home: "홈",
  customer: "고객관리",
  calendar: "일정",
  "olivia-bridge": "Olivia Bridge",
  "video-studio": "영상작업실",
  quote: "견적서",
  conti: "촬영 콘티",
  "select-galleries": "사진 셀렉",
  "work-journal": "업무일지",
  "all-apps": "모든 앱",
};
const PANEL_LABELS: Record<string, string> = {
  home: "작업 정보",
  customer: "고객 정보",
  calendar: "일정 정보",
  "olivia-bridge": "사진 정보",
  "video-studio": "작업 정보",
  quote: "견적 정보",
  conti: "콘티 정보",
  "person-select": "행사 정보",
  "select-galleries": "사진 정보",
  "work-journal": "기록 정보",
  "all-apps": "앱 정보",
};

function todayLabel() {
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "long",
  }).format(new Date()).replace(/\. /g, ".").replace(/\.$/, "");
}

export type DesktopToolChat = {
  mode: "standalone" | "review";
  open: boolean;
  title: string;
  onClose: () => void;
  onToggle: () => void;
};

export function DesktopCaseChrome({ appId, context, children, active = true, toolChat }: {
  appId: string;
  context?: WindowContext;
  children?: ReactNode;
  active?: boolean;
  toolChat?: DesktopToolChat;
}) {
  const header = useContext(DesktopHeaderSlots);
  const [homeFilter, setHomeFilter] = useState<HomeFilter>("all");
  const launchHref = useDesktopAppLauncher();
  const openApp = useOliviaDesktopStore((state) => state.openApp);
  const updateWindowContext = useOliviaDesktopStore((state) => state.updateWindowContext);
  const [panelOpen, setPanelOpen] = useState(!DEFAULT_CLOSED_PANEL_APPS.has(appId));
  const [panelTab, setPanelTab] = useState<"info" | "olivia">("info");
  const [focusMode, setFocusMode] = useState(false);
  const [localTab, setLocalTab] = useState(appId === "home" ? "home" : appId);
  const [selection, setSelection] = useState<ShellSelection | null>(null);
  const selectedEntityId = useOliviaContextStore((state) => state.selectedEntityId);
  const selectedEntityType = useOliviaContextStore((state) => state.selectedEntityType);
  const {
    clientId,
    workflowRunId,
    detail,
    galleries,
    loadState: caseLoadState,
    enabled: caseEnabled,
  } = useDesktopCaseData(appId, context);

  useEffect(() => {
    setPanelOpen(!DEFAULT_CLOSED_PANEL_APPS.has(appId));
    setPanelTab("info");
    setFocusMode(false);
    setLocalTab(appId === "home" ? "home" : appId);
    setSelection(null);
  }, [appId]);

  // 같은 앱 안에서 일반 실행/다른 문서로 대상이 바뀌면 이전 행 선택과 설명을 즉시 폐기한다.
  useEffect(() => {
    if (appId !== "conti") setSelection(null);
  }, [appId, context?.contextScope, context?.documentId, context?.launchRequestId, context?.resourceId, clientId, workflowRunId]);

  useEffect(() => {
    if (!active) return;
    const updateSelection = (event: Event) => {
      const next = (event as CustomEvent<ShellSelectionEventDetail>).detail;
      const expectedWindowId = appId === "home" ? "home" : appId;
      if (!next || next.sourceAppId !== appId || next.sourceWindowId !== expectedWindowId) return;
      if ("clear" in next && next.clear) {
        setSelection(null);
        if (appId === "customer") setLocalTab("customer");
        if (next.context) updateWindowContext(expectedWindowId, withWindowContextScope(next.context));
      } else if (next.title) {
        setSelection(next);
        if (appId === "customer") setLocalTab("customer-selected");
        if (next.context) updateWindowContext(expectedWindowId, withWindowContextScope(next.context));
      }
    };
    window.addEventListener("olivia-shell-selection", updateSelection);
    return () => window.removeEventListener("olivia-shell-selection", updateSelection);
  }, [active, appId, updateWindowContext]);

  useEffect(() => {
    if (appId !== "quote" || selectedEntityType !== "quote-item" || !selectedEntityId) return;
    setSelection({
      sourceAppId: appId,
      sourceWindowId: appId,
      itemId: selectedEntityId,
      title: "선택한 견적 항목",
      subtitle: selectedEntityId,
      next: "선택 항목의 수량과 금액을 편집합니다.",
      appId,
      context: { ...context, featureItemId: selectedEntityId },
      featureItemId: selectedEntityId,
    });
  }, [appId, context, selectedEntityId, selectedEntityType]);

  useEffect(() => {
    if (appId !== "calendar") return;
    const syncView = (event: Event) => {
      const viewMode = (event as CustomEvent<{ viewMode?: string }>).detail?.viewMode;
      if (viewMode === "month") setLocalTab("calendar");
      if (viewMode === "week") setLocalTab("calendar-week");
    };
    window.addEventListener("olivia-calendar-view-mode", syncView);
    return () => window.removeEventListener("olivia-calendar-view-mode", syncView);
  }, [appId]);

  const verifiedTargetVisible = context?.targetVerified === true || caseEnabled;
  const clientName = caseEnabled
    ? detail?.client?.name ?? detail?.client?.hospital_name
    : verifiedTargetVisible ? context?.clientName : undefined;
  const run = detail?.workflowRun;
  const progress = detail?.workflowCheckProgress;

  const tabs = useMemo<ShellTab[]>(() => {
    if (appId === "home") return [
      { key: "home", label: "홈·오늘", icon: House },
      { key: "recent", label: "최근 작업", icon: History },
    ];
    if (appId === "calendar") return [
      { key: "calendar", label: "월간 일정", subtitle: new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "long" }).format(new Date()), icon: CalendarDays },
      { key: "calendar-week", label: "주간 일정", subtitle: "이번 주", icon: History },
    ];
    if (appId === "customer") {
      const result: ShellTab[] = [{ key: "customer", label: "고객관리", subtitle: "전체 촬영건", icon: UsersRound }];
      if (context?.clientName) result.push({
        key: "customer-selected",
        label: context.clientName,
        subtitle: context.projectName && context.projectName !== context.clientName ? context.projectName : "고객 상세",
        icon: FolderOpen,
      });
      return result;
    }
    if (caseEnabled && clientId && workflowRunId) {
      const base = { clientId, clientName, workflowRunId, projectId: workflowRunId };
      const result: ShellTab[] = [];
      const quoteId = detail?.resourceIds?.quote ?? (appId === "quote" ? context?.resourceId : null);
      if (quoteId) result.push({ key: "quote", label: "견적서", subtitle: clientName, icon: FileText, href: "/quote", context: { ...base, resourceId: quoteId, documentId: quoteId, documentType: "quote" } });
      const contiId = detail?.resourceIds?.conti ?? (appId === "conti" ? context?.resourceId : null);
      if (contiId || appId === "conti") result.push({ key: "conti", label: "촬영 콘티", subtitle: clientName, icon: LayoutGrid, href: "/conti", context: { ...base, resourceId: contiId ?? undefined, documentType: "conti" } });
      const gallery = galleries[0] ?? (appId === "select-galleries" && context?.resourceId ? { id: context.resourceId } : null);
      if (gallery || appId === "select-galleries") result.push({ key: "select-galleries", label: "사진 셀렉", subtitle: gallery?.title ?? clientName, icon: Images, href: gallery ? `/select-galleries/${gallery.id}` : "/select-galleries", context: { ...base, resourceId: gallery?.id, routeHref: gallery ? `/select-galleries/${gallery.id}` : "/select-galleries" } });
      return result;
    }
    return [{ key: appId, label: getOliviaApp(appId)?.title ?? APP_LABELS[appId] ?? appId, subtitle: verifiedTargetVisible ? context?.documentTitle ?? context?.projectName : undefined, icon: appId === "olivia-bridge" || appId === "video-studio" ? Images : FileText }];
  }, [appId, caseEnabled, clientId, clientName, context?.clientName, context?.documentTitle, context?.projectName, context?.resourceId, detail, galleries, verifiedTargetVisible, workflowRunId]);

  const handleTab = (tab: ShellTab) => {
    setLocalTab(tab.key);
    if (tab.href && tab.context) {
      launchHref(tab.href, clientName ?? tab.label, tab.context);
      return;
    }
    window.dispatchEvent(new CustomEvent("olivia-shell-tab", { detail: { appId, tab: tab.key } }));
  };

  const openSelection = () => {
    if (!selection) return;
    const selectionContext: WindowContext = withWindowContextScope({
      ...selection.context,
      clientId: selection.context?.clientId ?? context?.clientId,
      workflowRunId: selection.context?.workflowRunId ?? context?.workflowRunId ?? context?.projectId,
      projectId: selection.context?.projectId ?? context?.projectId ?? context?.workflowRunId,
      featureItemId: selection.featureItemId ?? selection.itemId,
    });
    if (selection.href) {
      launchHref(selection.href, selection.title, selectionContext);
      return;
    }
    if (!selection.appId) return;
    const app = getOliviaApp(selection.appId);
    if (!app) return;
    openApp({ appId: app.id, title: app.title, width: app.defaultSize.width, height: app.defaultSize.height, context: selectionContext });
  };

  const appLabel = getOliviaApp(appId)?.title ?? APP_LABELS[appId] ?? appId;
  const isGallery = appId === "person-select" && context?.resourceType === "person-select-gallery";
  const showSidePanel = !toolChat && panelOpen && !focusMode && !isGallery;
  const contextTitle = appId === "conti" ? "콘티" : appLabel;
  const contiSummary = appId === "conti" ? selection?.contiSummary : undefined;
  const contextSubtitle = selection?.title
    ?? (verifiedTargetVisible ? context?.documentTitle ?? clientName ?? run?.project_name ?? context?.projectName : undefined)
    ?? (appId === "home" ? todayLabel() : appId === "conti" ? "새 콘티" : "목록");
  const currentChildren = appId === "home"
    ? localTab === "recent" ? <div className={styles.recentWorkspace}><DesktopRecentNotice /></div> : <TodayWindowContent filter={homeFilter} />
    : children;
  const headerTarget = appId === "home" ? todayLabel() : appId === "olivia-bridge" ? header.bridge?.folder : contextSubtitle;
  const headerPath = <>
    <ChevronRight size={13} aria-hidden="true" />
    <strong>{contextTitle}</strong>
    {headerTarget ? <><ChevronRight size={13} aria-hidden="true" /><span title={headerTarget}>{headerTarget}</span></> : null}
  </>;
  const headerActions = toolChat ? (
    <button type="button" data-active={!toolChat.open} onClick={toolChat.onToggle} aria-pressed={!toolChat.open}>
      <Maximize size={15} /> 집중 보기
    </button>
  ) : <>
    <button type="button" data-active={panelOpen && !focusMode} onClick={() => {
      if (DEDICATED_INSPECTOR_APPS.has(appId)) {
        window.dispatchEvent(new CustomEvent("olivia-bridge-open-inspector"));
        return;
      }
      setFocusMode(false);
      setPanelOpen((value) => !value);
    }} aria-pressed={panelOpen && !focusMode}>
      <SlidersHorizontal size={15} /> {PANEL_LABELS[appId] ?? "작업 정보"}
    </button>
    <button type="button" data-active={focusMode} onClick={() => { setFocusMode((value) => !value); setPanelOpen(false); }} aria-pressed={focusMode}>
      <Maximize size={15} /> 집중 보기
    </button>
  </>;

  return (
    <div className={styles.caseChrome} data-panel-open={showSidePanel || toolChat?.open || false} data-tool-chat={toolChat?.mode} data-focus={focusMode} data-has-tabs={tabs.length > 1} data-gallery={isGallery || undefined}>
      {active && header.path ? createPortal(headerPath, header.path) : null}
      {active && header.actions && !isGallery ? createPortal(headerActions, header.actions) : null}
      <section className={styles.caseChromeStage}>
        {!isGallery && tabs.length > 1 ? (
          <div className={styles.desktopScreenToolbar}>
          <nav className={styles.caseTabs} role="tablist" aria-label={`${appLabel} 보기`}>
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const active = caseEnabled ? appId === tab.key : localTab === tab.key;
              return (
                <button key={tab.key} type="button" role="tab" aria-selected={active} onClick={() => handleTab(tab)}>
                  <Icon size={17} strokeWidth={1.75} />
                  <span><strong>{tab.label}</strong>{tab.subtitle ? <small>{tab.subtitle}</small> : null}</span>
                </button>
              );
            })}
          </nav>
          {appId === "home" && localTab === "home" ? <>
            <div className={styles.homeFilters} role="group" aria-label="작업 종류">
              {([["all", "전체"], ["document", "문서"], ["media", "사진·영상"]] as const).map(([key, label]) => (
                <button key={key} type="button" data-active={homeFilter === key} onClick={() => setHomeFilter(key)}>{label}</button>
              ))}
            </div>
            <button type="button" className={styles.homePrimaryAction} disabled={!selection?.href} onClick={openSelection}>
              <ArrowUpRight size={14} /> 이어 열기
            </button>
          </> : null}
          </div>
        ) : null}
        <div className={styles.caseChromeContent}>{currentChildren}</div>
      </section>
      {toolChat?.open ? <DesktopAppChatPanel open tool screenTitle={toolChat.title} onClose={toolChat.onClose} /> : null}
      {showSidePanel ? (
        <aside className={styles.caseSidePanel}>
          <header className={styles.casePanelHeader}><strong>{PANEL_LABELS[appId] ?? "작업 정보"}</strong><button type="button" onClick={() => setPanelOpen(false)} aria-label="패널 닫기"><X size={16} /></button></header>
          <div className={styles.casePanelTabs} role="tablist" aria-label="오른쪽 패널">
            <button type="button" role="tab" aria-selected={panelTab === "info"} onClick={() => setPanelTab("info")}>작업 정보</button>
            {/* 홈은 본문에 채팅이 있다. 채팅은 하나뿐이라 여기서 열면 본문 채팅이 비게 된다. */}
            {appId === "home" ? null : <button type="button" role="tab" aria-selected={panelTab === "olivia"} onClick={() => setPanelTab("olivia")}>Olivia</button>}
          </div>
          {panelTab === "info" ? appId === "conti" ? (
            <div className={styles.casePanelInfo}>
              {contiSummary ? <>
                <section><strong>{contextSubtitle}</strong></section>
                <dl>
                  <div><dt>병원명</dt><dd>{contiSummary.hospitalName || "미지정"}</dd></div>
                  <div><dt>장면 수</dt><dd>{contiSummary.sceneCount}개</dd></div>
                  <div><dt>총 분</dt><dd>{contiSummary.minutes}분</dd></div>
                  <div><dt>공유 상태</dt><dd>{contiSummary.shareStatus}</dd></div>
                </dl>
              </> : <p>콘티를 만들거나 이전 콘티를 열어 주세요.</p>}
            </div>
          ) : (
            <div className={styles.casePanelInfo}>
              <section>
                <span>{appLabel}</span>
                <strong>{selection?.title ?? contextSubtitle}</strong>
                {(selection?.subtitle ?? contextSubtitle) !== (selection?.title ?? contextSubtitle)
                  ? <small>{selection?.subtitle ?? contextSubtitle}</small>
                  : null}
                {selection?.href || selection?.appId ? (
                  <div className={styles.casePanelActions}>
                    <button
                      type="button"
                      className={styles.casePanelPrimary}
                      onClick={openSelection}
                    >
                      <ArrowUpRight size={14} /> 이어 열기
                    </button>
                  </div>
                ) : null}
              </section>
              <dl>
                <div><dt>현재 상태</dt><dd>{caseLoadState === "loading" ? "불러오는 중" : caseLoadState === "error" ? "정보를 불러오지 못함" : run?.status === "completed" ? "완료" : run ? "진행 중" : "선택 정보"}</dd></div>
                {progress ? <div><dt>진행</dt><dd>{progress.done ?? 0} / {progress.total ?? 18} 완료</dd></div> : null}
                <div><dt>연결 자료</dt><dd>{tabs.map((tab) => tab.label).join(" · ")}</dd></div>
              </dl>
              <div className={styles.casePanelNext}><span>다음에 확인할 내용</span><p>{selection?.next ?? "현재 작업과 연결된 자료를 확인합니다."}</p></div>
              <p>고객과 촬영건을 유지한 채 이어서 작업합니다.</p>
            </div>
          ) : <OliviaChatDockTarget id={`desktop-case-${workflowRunId ?? appId}`} priority={90} className={styles.casePanelChat} />}
        </aside>
      ) : null}
    </div>
  );
}

function DesktopRecentNotice() {
  const launchHref = useDesktopAppLauncher();
  const { data, initialized, error } = useOliviaRuntimeStatus();
  const entries = useMemo<StatusPanelEntry[]>(() => {
    const seen = new Set<string>();
    return (data?.recentActivity ?? []).filter((entry) => {
      if (!entry.href || seen.has(entry.href)) return false;
      seen.add(entry.href);
      return true;
    }).slice(0, 8);
  }, [data]);

  if (!initialized) return <div><History size={20} /><strong>최근 작업을 불러오는 중입니다</strong></div>;
  if (error && !data) return <div><History size={20} /><strong>최근 작업을 불러오지 못했습니다</strong><p>홈의 이어할 작업에서 다시 확인할 수 있습니다.</p></div>;
  if (!entries.length) return <div><History size={20} /><strong>최근 작업이 없습니다</strong></div>;
  return <div><History size={20} /><strong>최근 작업</strong><div>{entries.map((entry) => <button key={entry.id} type="button" onClick={() => entry.href && launchHref(entry.href, entry.title, { clientId: entry.clientId ?? undefined, workflowRunId: entry.workflowRunId ?? undefined, projectId: entry.workflowRunId ?? undefined, featureItemId: entry.id })}><span><b>{entry.title}</b><small>{entry.detail}</small></span><ArrowUpRight size={14} /></button>)}</div></div>;
}
