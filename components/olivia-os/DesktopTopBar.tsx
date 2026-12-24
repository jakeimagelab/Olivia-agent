"use client";

import Image from "next/image";
import { createContext } from "react";
import { ChevronDown, MessageCircle } from "lucide-react";
import { useOliviaDesktopStore } from "@/lib/store/useOliviaDesktopStore";
import { useOliviaDesktopUtilityStore } from "@/lib/store/useOliviaDesktopUtilityStore";
import { NAS_STATE_LABEL, useSharedPhotoWorkerStatus } from "@/lib/remote-jobs/useSharedPhotoWorkerStatus";
import { useHermesState } from "@/lib/system-status/useHermesState";
import { getOliviaApp } from "./registry/oliviaAppRegistry";
import { PhotoTaskStatusBar } from "./PhotoTaskStatusBar";
import styles from "./OliviaDesktop.module.css";

export type BridgeHeaderLocation = { folder: string; source: "local" | "nas" | null; error: boolean; reviewTitle?: string };
export const DesktopHeaderSlots = createContext<{ path: HTMLDivElement | null; actions: HTMLDivElement | null; bridge: BridgeHeaderLocation | null }>({
  path: null, actions: null, bridge: null,
});

export function DesktopTopBar({ pathRef, actionsRef, bridge, appChatOpen, toggleAppChat }: {
  pathRef: (element: HTMLDivElement | null) => void;
  actionsRef: (element: HTMLDivElement | null) => void;
  bridge: BridgeHeaderLocation | null;
  appChatOpen: boolean;
  toggleAppChat: () => void;
}) {
  const activeWindowId = useOliviaDesktopStore((state) => state.activeWindowId);
  const activeWindow = useOliviaDesktopStore((state) => activeWindowId ? state.windows[activeWindowId] : undefined);

  const openApp = useOliviaDesktopStore((state) => state.openApp);
  const setGlobalSearchOpen = useOliviaDesktopUtilityStore((state) => state.setGlobalSearchOpen);
  const { nasTone, workers, state: workerStatus } = useSharedPhotoWorkerStatus();
  const hermes = useHermesState();
  const studioOnline = workers[0]?.online === true;
  const studioLabel = workerStatus === "idle" ? "연결 확인 중" : !studioOnline ? "워커 꺼짐"
    : hermes === "offline" ? "Hermes 꺼짐" : hermes === "online" ? "연결" : "Hermes 확인 중";
  const macTone = workerStatus === "idle" ? "offline" : !studioOnline ? "disconnected"
    : hermes === "offline" ? "error" : hermes === "online" ? "ok" : "offline";

  const bridgeActive = activeWindow?.appId === "olivia-bridge";
  const location = bridgeActive ? bridge : null;
  const local = location?.source === "local";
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
          {local ? <span><i data-tone={location?.error ? "error" : "ok"} />MacBook 로컬</span> : null}
          <span title={studioLabel} aria-label={`Mac Studio · ${studioLabel}`}>
            <i data-tone={macTone} />Mac Studio{studioOnline && hermes === "offline" ? " · Hermes 꺼짐" : ""}
          </span>
          <span data-tone={nasTone}><i data-tone={nasTone} />NAS {NAS_STATE_LABEL[nasTone]}</span>
        </div>
        <PhotoTaskStatusBar bridgeActive={bridgeActive} />
        <div className={styles.caseContextActions} ref={actionsRef} />
        <button type="button" className={`${styles.topBarOliviaButton} ${appChatOpen ? styles.topBarOliviaButtonActive : ""}`} onClick={toggleAppChat} aria-label="Olivia 불러오기" aria-pressed={appChatOpen}><MessageCircle size={17} /><span>Olivia</span></button>
      </div>
    </header>
  );
}
