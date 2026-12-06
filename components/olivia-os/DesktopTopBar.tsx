"use client";

import Image from "next/image";
import { createContext } from "react";
import { ChevronDown, MessageCircle } from "lucide-react";
import { useOliviaDesktopStore } from "@/lib/store/useOliviaDesktopStore";
import { useOliviaDesktopUtilityStore } from "@/lib/store/useOliviaDesktopUtilityStore";
import { getOliviaApp } from "./registry/oliviaAppRegistry";
import { useOliviaRuntimeStatus } from "./OliviaRuntimeStatusProvider";
import { PhotoTaskStatusBar } from "./PhotoTaskStatusBar";
import styles from "./OliviaDesktop.module.css";

export type BridgeHeaderLocation = { folder: string; source: "local" | "nas" | null; error: boolean; linked: boolean };
export const DesktopHeaderSlots = createContext<{ path: HTMLDivElement | null; actions: HTMLDivElement | null; bridge: BridgeHeaderLocation | null }>({
  path: null, actions: null, bridge: null,
});

export function DesktopTopBar({ pathRef, actionsRef, bridge }: {
  pathRef: (element: HTMLDivElement | null) => void;
  actionsRef: (element: HTMLDivElement | null) => void;
  bridge: BridgeHeaderLocation | null;
}) {
  const activeWindowId = useOliviaDesktopStore((state) => state.activeWindowId);
  const activeWindow = useOliviaDesktopStore((state) => activeWindowId ? state.windows[activeWindowId] : undefined);

  const openApp = useOliviaDesktopStore((state) => state.openApp);
  const setGlobalSearchOpen = useOliviaDesktopUtilityStore((state) => state.setGlobalSearchOpen);
  const appChatOpen = useOliviaDesktopUtilityStore((state) => state.appChatOpen);
  const toggleAppChat = useOliviaDesktopUtilityStore((state) => state.toggleAppChat);
  const { data: runtimeStatus, initialized: runtimeStatusInitialized } = useOliviaRuntimeStatus();
  const workerStatus = runtimeStatus?.diagnostics.items.find((item) => item.id === "worker");
  const nasStatus = runtimeStatus?.diagnostics.items.find((item) => item.id === "nas_connection");
  const workerOnline = workerStatus?.level === "ok";
  const nasConnected = nasStatus?.level === "ok";

  const location = activeWindow?.appId === "olivia-bridge" ? bridge : null;
  const local = location?.source === "local";
  const sourceTone = location?.error ? "error" : local || workerOnline ? "ok" : workerStatus?.level === "error" ? "error" : "offline";
  const nasOnline = Boolean(nasConnected || location?.linked);
  const nasTone = nasOnline ? "ok" : nasStatus?.level === "error" ? "error" : "offline";
  const openWorkspace = () => {
    const app = getOliviaApp("all-apps");
    if (!app) return;
    setGlobalSearchOpen(false);
    openApp({
      appId: app.id,
      title: app.title,
      width: app.defaultSize.width,
      height: app.defaultSize.height,
    });
  };

  return (
    <header className={styles.topBar} data-home={!activeWindowId} data-common-header>
      <div className={styles.topBarLeft}>
        <Image className={styles.topBarLogo} src="/assets/photoclinic-logo.png" alt="포토클리닉" width={307} height={276} priority />
        <button type="button" className={styles.workspaceLauncher} onClick={openWorkspace}>
          작업실 <ChevronDown size={13} />
        </button>
        <div className={styles.topBarLocation} ref={pathRef} />
      </div>
      <div className={styles.topBarRight}>
        <div className={styles.headerWorkspaceStatus} role="status" aria-label="파일 연결 상태">
          <span><i data-tone={runtimeStatusInitialized || location?.source ? sourceTone : "offline"} />{local ? "MacBook 로컬" : "Mac Studio"}</span>
          <span><i data-tone={nasTone} />NAS {nasOnline ? "연결" : "미연결"}</span>
        </div>
        <PhotoTaskStatusBar />
        <div className={styles.caseContextActions} ref={actionsRef} />
        <button type="button" className={`${styles.topBarOliviaButton} ${appChatOpen ? styles.topBarOliviaButtonActive : ""}`} onClick={toggleAppChat} aria-label="Olivia 불러오기"><MessageCircle size={17} /><span>Olivia</span></button>
      </div>
    </header>
  );
}
