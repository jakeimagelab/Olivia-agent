"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { loadDesktopState, useOliviaDesktopStore } from "@/lib/store/useOliviaDesktopStore";
import { useOliviaDesktopUtilityStore } from "@/lib/store/useOliviaDesktopUtilityStore";
import { HomeDashboardDataProvider } from "@/components/dashboard/HomeDashboardData";
import { clearOliviaRootLaunchParams, type OliviaRootLaunch } from "@/lib/olivia/navigation/clientRoute";
import { BRIDGE_STANDALONE_TOOL_TITLES, bridgeStandaloneToolFromHref } from "@/lib/photo-bridge/photoToolLink";
import { requestOliviaDesktopExitConfirmation } from "@/lib/olivia/desktopExitGuard";
import { useOliviaDesktopContextBridge } from "./useOliviaDesktopContextBridge";
import { DesktopHeaderSlots, DesktopTopBar, type BridgeHeaderLocation } from "./DesktopTopBar";
import { DesktopSurface } from "./DesktopSurface";
import { DesktopDock } from "./DesktopDock";
import { DesktopGlobalSearch } from "./DesktopGlobalSearch";
import { DesktopUtilityToast } from "./DesktopUtilityToast";
import { DesktopAppChatPanel } from "./DesktopAppChatPanel";
import { oliviaAppRegistry } from "./registry/oliviaAppRegistry";
import { DesktopShellErrorBoundary } from "./DesktopShellErrorBoundary";
import { OliviaRuntimeStatusProvider } from "./OliviaRuntimeStatusProvider";
import { useDesktopAppLauncher } from "./useDesktopAppLauncher";
import styles from "./OliviaDesktop.module.css";

function OliviaDesktopContent({ initialLaunch }: { initialLaunch?: OliviaRootLaunch | null }) {
  const [appChatMounted, setAppChatMounted] = useState(false);
  const [closedToolChat, setClosedToolChat] = useState<string | null>(null);
  const [headerPath, setHeaderPath] = useState<HTMLDivElement | null>(null);
  const [headerActions, setHeaderActions] = useState<HTMLDivElement | null>(null);
  const [bridgeLocation, setBridgeLocation] = useState<BridgeHeaderLocation | null>(null);
  const launchApp = useDesktopAppLauncher();

  useEffect(() => {
    const receive = (event: Event) => setBridgeLocation((event as CustomEvent<BridgeHeaderLocation | null>).detail);
    window.addEventListener("olivia-bridge-header", receive);
    return () => window.removeEventListener("olivia-bridge-header", receive);
  }, []);
  const handledInitialLaunchRef = useRef<OliviaRootLaunch | null>(null);
  const desktopLoadedRef = useRef(false);
  const activeWindowId = useOliviaDesktopStore((state) => state.activeWindowId);
  const activeWindow = useOliviaDesktopStore((state) => activeWindowId ? state.windows[activeWindowId] : undefined);
  const appChatOpen = useOliviaDesktopUtilityStore((state) => state.appChatOpen);
  const setAppChatOpen = useOliviaDesktopUtilityStore((state) => state.setAppChatOpen);

  useOliviaDesktopContextBridge();

  useEffect(() => {
    window.addEventListener("beforeunload", requestOliviaDesktopExitConfirmation);
    return () => window.removeEventListener("beforeunload", requestOliviaDesktopExitConfirmation);
  }, []);

  useEffect(() => {
    const previousHtmlOverflow = document.documentElement.style.overflow;
    const previousBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = "hidden";
    document.body.style.overflow = "hidden";
    // 일반 실행·재실행은 저장된 작업 창을 보존하되 활성 창을 복원하지 않아 홈에서 시작한다.
    // 명시적인 initialLaunch는 다음 effect가 정확한 앱을 다시 활성화한다.
    if (!desktopLoadedRef.current) {
      desktopLoadedRef.current = true;
      loadDesktopState(new Set(oliviaAppRegistry.map((app) => app.id)), { startAtHome: true });
    }
    return () => {
      document.documentElement.style.overflow = previousHtmlOverflow;
      document.body.style.overflow = previousBodyOverflow;
    };
  }, []);

  useEffect(() => {
    if (!initialLaunch || handledInitialLaunchRef.current === initialLaunch) return;
    handledInitialLaunchRef.current = initialLaunch;
    if (initialLaunch.appId !== "customer" && initialLaunch.routeHref) {
      launchApp(initialLaunch.routeHref);
      return;
    }
    const app = oliviaAppRegistry.find((candidate) => candidate.id === initialLaunch.appId);
    if (!app) return;
    useOliviaDesktopStore.getState().openApp({
      appId: app.id,
      title: app.title,
      width: app.defaultSize.width,
      height: app.defaultSize.height,
      context: {
        clientId: initialLaunch.clientId,
        projectId: initialLaunch.workflowRunId,
        workflowRunId: initialLaunch.workflowRunId,
        routeHref: initialLaunch.routeHref ?? "/clients",
      },
    });
    window.history.replaceState(window.history.state, "", clearOliviaRootLaunchParams(window.location.href));
  }, [initialLaunch, launchApp]);

  const toolHref = activeWindow?.appId === "photo-workspace" ? activeWindow.context?.routeHref : undefined;
  const standaloneTool = toolHref ? bridgeStandaloneToolFromHref(toolHref) : undefined;
  const reviewTitle = activeWindowId === "olivia-bridge" ? bridgeLocation?.reviewTitle : undefined;
  const toolTitle = standaloneTool ? BRIDGE_STANDALONE_TOOL_TITLES[standaloneTool] : reviewTitle;
  const toolChatScope = toolTitle ? `${activeWindowId}:${activeWindow?.context?.launchRequestId ?? ""}:${toolTitle}` : null;
  const showToolChat = toolChatScope !== null && closedToolChat !== toolChatScope;
  // 홈은 본문에 채팅이 있으므로 같은 채팅을 옆 패널로 또 열지 않는다.
  const showAppChat = Boolean(appChatOpen && activeWindowId && !toolChatScope && activeWindowId !== "olivia-chat");

  useEffect(() => {
    if (closedToolChat !== null && closedToolChat !== toolChatScope) setClosedToolChat(null);
  }, [closedToolChat, toolChatScope]);

  const toggleAppChat = useCallback(() => {
    if (toolChatScope) setClosedToolChat((current) => current === toolChatScope ? null : toolChatScope);
    else if (!useOliviaDesktopStore.getState().activeWindowId) {
      document.querySelector<HTMLTextAreaElement>('[data-olivia-chat-dock="desktop-home"] textarea')?.focus();
    } else useOliviaDesktopUtilityStore.getState().toggleAppChat();
  }, [toolChatScope]);

  const chatScreenTitle = [
    activeWindow?.title ?? "홈",
    activeWindow?.context?.documentTitle ?? activeWindow?.context?.projectName ?? activeWindow?.context?.clientName,
  ].filter(Boolean).join(" · ");

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key === "Process") return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "j") {
        event.preventDefault();
        if (useOliviaDesktopStore.getState().activeWindowId === "olivia-bridge") return;
        toggleAppChat();
        return;
      }
      if (event.key === "Escape" && !toolChatScope && useOliviaDesktopUtilityStore.getState().appChatOpen) {
        setAppChatOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [setAppChatOpen, toggleAppChat, toolChatScope]);

  useEffect(() => {
    if (showAppChat) {
      setAppChatMounted(true);
      return;
    }
    const timer = window.setTimeout(() => setAppChatMounted(false), 340);
    return () => window.clearTimeout(timer);
  }, [showAppChat]);

  return (
    <div className={styles.desktop} data-home={!activeWindowId} data-olivia-desktop-root>
      <OliviaRuntimeStatusProvider>
        <HomeDashboardDataProvider>
          <div className={styles.desktopBody} data-chat-open={showAppChat} data-active-app={activeWindow?.appId ?? "home"}>
            <section className={styles.desktopStage}>
              <DesktopTopBar
                pathRef={setHeaderPath}
                actionsRef={setHeaderActions}
                bridge={bridgeLocation}
                appChatOpen={showToolChat || showAppChat}
                toggleAppChat={toggleAppChat}
              />
              <DesktopHeaderSlots.Provider value={{ path: headerPath, actions: headerActions, bridge: bridgeLocation }}>
                <DesktopSurface toolChat={toolTitle ? {
                  mode: standaloneTool ? "standalone" : "review",
                  open: showToolChat,
                  title: toolTitle,
                  onClose: () => setClosedToolChat(toolChatScope),
                  onToggle: toggleAppChat,
                } : undefined} />
              </DesktopHeaderSlots.Provider>
            </section>
            {!toolChatScope && appChatMounted ? <DesktopAppChatPanel open={showAppChat} screenTitle={chatScreenTitle} onClose={() => setAppChatOpen(false)} /> : null}
          </div>
        </HomeDashboardDataProvider>
        <div className={styles.dockArea}><DesktopDock appChatOpen={showToolChat || showAppChat} toggleAppChat={toggleAppChat} /></div>
        <DesktopGlobalSearch />
        <DesktopUtilityToast />
      </OliviaRuntimeStatusProvider>
    </div>
  );
}

export default function OliviaDesktop({ initialLaunch }: { initialLaunch?: OliviaRootLaunch | null }) {
  return <DesktopShellErrorBoundary><OliviaDesktopContent initialLaunch={initialLaunch} /></DesktopShellErrorBoundary>;
}
