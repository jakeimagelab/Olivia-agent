"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { MobileErrorBoundary } from "./MobileErrorBoundary";
import MobileBottomNav from "./MobileBottomNav";
import MobileHome from "./MobileHome";
import MobileCalendar from "./MobileCalendar";
import MobileMemo from "./MobileMemo";
import MobileClients from "./MobileClients";
import MobileContiFieldView from "./MobileContiFieldView";
import MobileDocuments, { type MobileDocumentsSection } from "./MobileDocuments";
import MobileMail from "./MobileMail";
import MobileMore from "./MobileMore";
import MobileSettings, { MobileMemory } from "./MobileSettings";
import MobileWork from "./MobileWork";
import { MobileQuickMic } from "./MobileInput";
import { MobileWorkProvider } from "./MobileWorkProvider";
import { useMobileKeyboard } from "./useMobileKeyboard";
import { HomeDashboardDataProvider } from "@/components/dashboard/HomeDashboardData";
import { OliviaRuntimeStatusProvider } from "@/components/olivia-os/OliviaRuntimeStatusProvider";
import MobileResourcePreview from "./MobileResourcePreview";
import MobileAllApps from "./MobileAllApps";
import MobilePersonSelect from "./MobilePersonSelect";
import MobileBridgeStatus from "./MobileBridgeStatus";
import { OliviaUiSurfaceProvider } from "@/lib/olivia/surfaceContext";
import { PHOTO_PROJECTS_LABEL } from "@/lib/person-select/types";
import { useOliviaConversationStore } from "@/lib/store/useOliviaConversationStore";
import {
  buildMobileNavigationUrl,
  parseMobileNavigation,
  primaryViewForNavigation,
  resolveMobileStartupNavigation,
  type MobileNavigationState,
  type MobileOliviaTarget,
  type MobilePrimaryView,
} from "@/lib/olivia/mobile/navigation";
import styles from "./OliviaMobileShell.module.css";
import { clearOliviaRootLaunchParams, type OliviaRootLaunch } from "@/lib/olivia/navigation/clientRoute";
import GlobalRecordingBar from "@/components/voice/GlobalRecordingBar";
import { useOliviaContextStore } from "@/lib/store/oliviaContextStore";

const MobileVoice = dynamic(() => import("./MobileVoice"), {
  loading: () => <div className={styles.mobileFeatureLoading}>음성 기록을 준비하고 있어요...</div>,
});
const MobilePhotoWorkspace = dynamic(() => import("./MobilePhotoWorkspace"), {
  loading: () => <div className={styles.mobileFeatureLoading}>사진 작업을 준비하고 있어요...</div>,
});
const MobileVideoWorkspace = dynamic(() => import("./MobileVideoWorkspace"), {
  loading: () => <div className={styles.mobileFeatureLoading}>영상작업실 상태를 확인하고 있어요...</div>,
});
const MobilePrompter = dynamic(() => import("./MobilePrompter"), {
  loading: () => <div className={styles.mobileFeatureLoading}>프롬프터를 준비하고 있어요...</div>,
});

function currentNavigation(): MobileNavigationState {
  return typeof window === "undefined" ? { view: "home" } : parseMobileNavigation(window.location.search);
}

/** 화면 안에 이미 말하는 입력칸이 있거나, 녹음·촬영 조작이 우선인 화면. 나머지는 떠 있는 마이크로 말한다. */
const VIEWS_WITH_OWN_INPUT = new Set<MobileNavigationState["view"]>(["home", "work", "calendar", "photo-workspace", "photo-pending", "preview", "voice", "prompter", "memo", "conti"]);
const SCREEN_LABELS: Partial<Record<MobileNavigationState["view"], string>> = {
  clients: "고객", "person-select": PHOTO_PROJECTS_LABEL, bridge: "폴더 보기", "video-workspace": "영상작업실", documents: "문서", mail: "메일 발송", memory: "올리비아 기억",
};

export default function OliviaMobileShell(props: { initialLaunch?: OliviaRootLaunch | null }) {
  useMobileKeyboard();
  return <OliviaRuntimeStatusProvider><HomeDashboardDataProvider><MobileWorkProvider>
    <MobileScreens {...props} />
  </MobileWorkProvider></HomeDashboardDataProvider></OliviaRuntimeStatusProvider>;
}

function MobileScreens({ initialLaunch }: { initialLaunch?: OliviaRootLaunch | null }) {
  const [navigation, setNavigation] = useState<MobileNavigationState>(() => resolveMobileStartupNavigation(initialLaunch, typeof window === "undefined" ? "" : window.location.search));
  const startView = useRef(navigation);
  const [documentsSection, setDocumentsSection] = useState<MobileDocumentsSection>("quote-contract");
  const [oliviaTarget, setOliviaTarget] = useState<MobileOliviaTarget | null>(null);
  const isSending = useOliviaConversationStore((state) => state.isSending);

  useEffect(() => {
    const onPopState = () => setNavigation(currentNavigation());
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (initialLaunch) return;
    const startUrl = buildMobileNavigationUrl(window.location.href, startView.current);
    window.history.replaceState(window.history.state, "", startUrl);
  }, [initialLaunch]);

  useEffect(() => {
    if (initialLaunch?.appId !== "customer") return;
    const url = new URL(clearOliviaRootLaunchParams(window.location.href), window.location.origin);
    url.searchParams.set("mobileView", "clients");
    if (initialLaunch.clientId) url.searchParams.set("mobileTargetId", initialLaunch.clientId);
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [initialLaunch]);

  useEffect(() => {
    // 홈은 받은 대상을 채팅 칸이 직접 정리한다.
    if (["work", "more", "mail", "photo-pending", "calendar", "memo", "documents", "all-apps", "bridge", "photo-workspace", "video-workspace", "prompter", "voice", "settings", "memory"].includes(navigation.view)) {
      useOliviaContextStore.getState().clearWindowLink();
    }
  }, [navigation.view]);

  const navigate = useCallback((next: MobileNavigationState, mode: "push" | "replace" = "push") => {
    const url = buildMobileNavigationUrl(window.location.href, next);
    window.history[mode === "replace" ? "replaceState" : "pushState"]({ oliviaMobile: true }, "", url);
    setNavigation(next);
  }, []);

  const openOlivia = useCallback((target: MobileOliviaTarget | null) => {
    setOliviaTarget(target);
    navigate({ view: "home" });
  }, [navigate]);

  const navigatePrimary = useCallback((view: MobilePrimaryView) => {
    // 하단 메뉴의 일반 진입은 새 목록/기능 화면이다. 이전 고객·문서 문맥을 상속하지 않는다.
    useOliviaContextStore.getState().clearWindowLink();
    setOliviaTarget(null);
    navigate({ view });
  }, [navigate]);

  const openDocuments = useCallback((section: MobileDocumentsSection) => {
    setDocumentsSection(section);
    navigate({ view: "documents" });
  }, [navigate]);

  const closePreview = useCallback(() => {
    if (window.history.state?.oliviaMobile) window.history.back();
    else navigate({ view: "documents" }, "replace");
  }, [navigate]);

  const back = useCallback(() => {
    if (window.history.state?.oliviaMobile) window.history.back();
    else navigate({ view: "more" }, "replace");
  }, [navigate]);

  const screenFor = (state: MobileNavigationState) => {
    if (state.view === "preview") return <MobileResourcePreview resource={state} onRequestEdit={openOlivia} onClose={closePreview} />;
    if (state.view === "home") return <MobileHome target={oliviaTarget} onClearTarget={() => setOliviaTarget(null)}
      onOpenPreview={(resource) => navigate({ view: "preview", ...resource })}
      onOpenCalendar={() => navigatePrimary("calendar")} onOpenMail={(id) => navigate({ view: "mail", targetId: id })} />;
    if (state.view === "work") return <MobileWork />;
    if (state.view === "more") return <MobileMore onNavigate={navigatePrimary} onOpenDocuments={openDocuments} />;
    if (state.view === "settings") return <MobileSettings onOpenMemory={() => navigate({ view: "memory" })} onBack={back} />;
    if (state.view === "memory") return <MobileMemory onBack={back} />;
    if (state.view === "mail") return <MobileMail initialId={state.targetId} onBack={back} />;
    if (state.view === "calendar") return <MobileCalendar onOpenChat={() => openOlivia(null)} />;
    if (state.view === "memo") return <MobileMemo />;
    if (state.view === "clients") return <MobileClients
      initialClientId={state.targetId || null}
      initialWorkflowRunId={state.workflowRunId || null}
      onClientChange={(clientId) => navigate({ view: "clients", ...(clientId ? { targetId: clientId } : {}) }, "replace")}
      onWorkflowRunChange={(workflowRunId) => navigate({ view: "clients", ...(state.targetId ? { targetId: state.targetId } : {}), ...(workflowRunId ? { workflowRunId } : {}) }, "replace")}
      onOpenPreview={(resource) => navigate({ view: "preview", ...resource })}
      onOpenConti={(runId) => navigate({ view: "conti", targetId: runId })}
      onOpenPersonSelect={(eventId) => navigate({ view: "person-select", targetId: eventId })}
      onBack={back}
      onRequestOlivia={openOlivia}
    />;
    if (state.view === "conti") return <MobileContiFieldView initialRunId={state.targetId || null} onRunChange={(runId) => navigate({ view: "conti", ...(runId ? { targetId: runId } : {}) }, "replace")} onRequestOlivia={openOlivia} />;
    if (state.view === "person-select") return <MobilePersonSelect initialEventId={state.targetId || null} onEventChange={(eventId) => navigate({ view: "person-select", ...(eventId ? { targetId: eventId } : {}) }, "replace")} onRequestOlivia={openOlivia} />;
    if (state.view === "all-apps") return <MobileAllApps onNavigate={navigatePrimary} onRequestOlivia={openOlivia} />;
    if (state.view === "bridge") return <MobileBridgeStatus onRequestOlivia={openOlivia} />;
    if (state.view === "voice") return <MobileVoice />;
    if (state.view === "photo-workspace" || state.view === "photo-pending") return <MobilePhotoWorkspace onBack={back} onSent={() => openOlivia(null)} />;
    if (state.view === "video-workspace") return <MobileVideoWorkspace onRequestOlivia={openOlivia} />;
    if (state.view === "prompter") return <MobilePrompter />;
    return <MobileDocuments initialSection={documentsSection} onOpenPreview={(resource) => navigate({ view: "preview", ...resource })} />;
  };

  // 고객 상세는 "이 고객 건 물어보기" 입력칸이 따로 있다.
  const quickMic = !VIEWS_WITH_OWN_INPUT.has(navigation.view) && !(navigation.view === "clients" && navigation.targetId);

  return (
    <OliviaUiSurfaceProvider value="mobile">
      <main className={styles.shell} data-olivia-mobile-shell>
        <div className={styles.viewport}>
          {/* key로 view가 바뀔 때 바운더리를 새로 마운트한다 — 한 화면에서 난 에러가 다른
              화면으로 넘어간 뒤에도 남아있지 않게 한다. */}
          <MobileErrorBoundary key={navigation.view} onGoHome={() => navigate({ view: "home" }, "replace")}>
            {screenFor(navigation)}
          </MobileErrorBoundary>
        </div>
        {quickMic ? <MobileQuickMic key={navigation.view} busy={isSending} onSend={(text) => {
          void useOliviaConversationStore.getState().sendMessage(text);
          openOlivia(SCREEN_LABELS[navigation.view] ? { source: "screen", title: SCREEN_LABELS[navigation.view]! } : null);
        }} /> : null}
        {/* 문서 미리보기는 자체 하단 작업줄을 쓴다. 나머지 화면은 같은 하단 탭으로 이동한다. */}
        {navigation.view === "preview" ? null : (
          <MobileBottomNav activeView={primaryViewForNavigation(navigation)} onNavigate={navigatePrimary} />
        )}
        <GlobalRecordingBar
          surface="mobile"
          dockVisible={navigation.view !== "preview"}
          bottomOffset={navigation.view === "preview" ? 62 : 0}
          showWhenIdle={navigation.view === "voice"}
          onOpenRecording={() => navigate({ view: "voice" })}
        />
      </main>
    </OliviaUiSurfaceProvider>
  );
}
