"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";

import PhotoStudioExecutionBar from "@/components/photo-workspace/PhotoStudioExecutionBar";
import { PhotoStudioExecutionProvider } from "@/components/photo-workspace/PhotoStudioExecutionContext";
import { useOliviaDesktopStore, type WindowContext } from "@/lib/store/useOliviaDesktopStore";
import { DesktopWindowProvider } from "@/lib/desktopWindowContext";
import type { PhotoFileOpsMode, PhotoSelectMode, PhotoWorkspaceMode } from "@/components/photo-workspace/types";
import { resolveLegacyPhotoWorkspaceMode } from "@/components/photo-workspace/photoWorkspaceToolState";
import toolTheme from "@/components/photo-workspace/PhotoToolTheme.module.css";
import { PhotoToolProgressTarget } from "@/components/photo-workspace/usePhotoToolProgress";
import { useDesktopAppLauncher } from "../useDesktopAppLauncher";

// PhotoWorkspace는 독립 페이지에서 자체 제목을 그리지만 OS AppWindow에는 이미 제목 표시줄이
// 있다. 창에서는 hideHeader를 명시하고 기능 탭부터 렌더한다.
const PhotoWorkspace = dynamic(() => import("@/components/photo-workspace/PhotoWorkspace"), {
  ssr: false,
  loading: () => <div style={{ padding: 24, fontSize: 12, color: "#5A7470" }}>사진작업실을 준비하는 중...</div>,
});

const StandaloneBridgePhotoTool = dynamic(
  () => import("@/components/photo-workspace/StandaloneBridgePhotoTool").then((module) => module.StandaloneBridgePhotoTool),
  { ssr: false },
);

function BridgePhotoToolWindow({ href, windowId, launchRequestId }: { href: string; windowId: string; launchRequestId?: string }) {
  const launchApp = useDesktopAppLauncher();
  const active = useOliviaDesktopStore((state) => state.activeWindowId === windowId);
  const progressTarget = useMemo(() => ({ id: windowId, returnPath: href }), [href, windowId]);
  const frame = useRef<HTMLDivElement>(null);
  const returnToBridge = useCallback(() => {
    const desktop = useOliviaDesktopStore.getState();
    if (desktop.activeWindowId !== windowId) return;
    if (desktop.windows["olivia-bridge"]) desktop.restoreWindow("olivia-bridge");
    else launchApp("/olivia-bridge");
    desktop.minimizeWindow(windowId);
  }, [launchApp, windowId]);

  useLayoutEffect(() => {
    if (active) frame.current?.focus({ preventScroll: true });
  }, [active, launchRequestId]);

  useEffect(() => {
    if (!active) return;
    const escape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape" || event.isComposing || event.repeat) return;
      // Native confirmations consume Esc themselves. Visible application dialogs handle it before the tool closes.
      const dialogOpen = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"], dialog[open]')]
        .some((dialog) => dialog.getClientRects().length && getComputedStyle(dialog).visibility !== "hidden");
      if (dialogOpen) return;
      const target = event.target;
      event.preventDefault();
      event.stopPropagation();
      if (target instanceof HTMLElement && (frame.current?.contains(target) || target.closest("[data-desktop-tool-chat]"))
        && (target.isContentEditable || target.matches('textarea, select, input:not([type="checkbox"], [type="radio"], [type="button"])'))) {
        frame.current?.focus({ preventScroll: true });
        return;
      }
      returnToBridge();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [active, returnToBridge]);

  return <DesktopWindowProvider value={true}>
    <div ref={frame} tabIndex={-1} className={`${toolTheme.lightTool} ${toolTheme.frame}`}>
      <PhotoToolProgressTarget.Provider value={progressTarget}>
        <StandaloneBridgePhotoTool key={launchRequestId} href={href} onReturn={returnToBridge} />
      </PhotoToolProgressTarget.Provider>
    </div>
  </DesktopWindowProvider>;
}

export function PhotoWorkspaceWindowContent({ context, windowId = "photo-workspace" }: { context?: WindowContext; windowId?: string }) {
  const routeHref = context?.routeHref;
  const route = routeHref ? new URL(routeHref, "https://olivia.local") : null;
  if (route?.pathname.startsWith("/photo-tools/") && routeHref) {
    return <BridgePhotoToolWindow href={routeHref} windowId={windowId} launchRequestId={context?.launchRequestId} />;
  }
  const standaloneRetouching = route?.pathname === "/photo-retouching";
  const initialTool = route?.searchParams.get("tool") ?? undefined;
  const modeParam = route?.searchParams.get("mode");
  const legacyMode = resolveLegacyPhotoWorkspaceMode(modeParam);
  const validModes: readonly string[] = ["jpg-prep", "select", "raw-match", "local-file-match", "classification", "file-ops", "retouch"];
  const selectModeParam = route?.searchParams.get("selectMode");
  const fileOpsModeParam = route?.searchParams.get("fileOpsMode");
  const initialMode = legacyMode?.mode
    ?? (modeParam && validModes.includes(modeParam) ? modeParam as PhotoWorkspaceMode : null)
    ?? (standaloneRetouching ? "retouch" : null);
  const initialSelectMode = legacyMode?.selectMode
    ?? (selectModeParam && ["ai", "manual", "client", "tcut"].includes(selectModeParam) ? selectModeParam as PhotoSelectMode : null);
  const initialFileOpsMode = legacyMode?.fileOpsMode
    ?? (fileOpsModeParam && ["resize", "rename"].includes(fileOpsModeParam) ? fileOpsModeParam as PhotoFileOpsMode : null);
  return (
    <DesktopWindowProvider value={true}>
      <PhotoStudioExecutionProvider>
        <div data-photo-workspace-window style={{ width: "100%", height: "100%", minHeight: 0, display: "grid", gridTemplateRows: "auto minmax(0, 1fr)", overflow: "hidden" }}>
          <PhotoStudioExecutionBar showConnectionStatus={false} />
          <div style={{ minHeight: 0, overflow: "auto" }}>
            <PhotoWorkspace
              hideHeader
              initialMode={initialMode ?? undefined}
              initialTool={initialTool}
              initialSelectMode={initialSelectMode ?? undefined}
              initialFileOpsMode={initialFileOpsMode ?? undefined}
              clientId={context?.clientId}
              workflowRunId={context?.projectId ?? context?.workflowRunId}
              resourceId={context?.resourceId ?? context?.documentId}
            />
          </div>
        </div>
      </PhotoStudioExecutionProvider>
    </DesktopWindowProvider>
  );
}
