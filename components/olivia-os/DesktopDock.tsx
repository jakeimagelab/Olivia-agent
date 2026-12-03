"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import {
  CalendarDays,
  FileText,
  Film,
  Grid2X2,
  Home,
  Images,
  LayoutPanelTop,
  Library,
  MessageCircle,
  NotebookText,
  Palette,
  UserCheck,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import { getDockApps } from "./registry/oliviaAppRegistry";
import { useOliviaDesktopStore } from "@/lib/store/useOliviaDesktopStore";
import { createGeneralWindowContext } from "@/lib/olivia/desktop/windowContext";
import { useOliviaDesktopUtilityStore } from "@/lib/store/useOliviaDesktopUtilityStore";
import { resolveDockLayout, type DockIconSize } from "./dockLayout";
import styles from "./OliviaDesktop.module.css";

const DOCK_ICONS: Record<string, LucideIcon> = {
  customer: UsersRound,
  calendar: CalendarDays,
  "olivia-bridge": Images,
  "photo-retouching": Palette,
  "person-select": UserCheck,
  "video-studio": Film,
  quote: FileText,
  conti: LayoutPanelTop,
  "work-journal": NotebookText,
  documents: Library,
};

const DOCK_LABELS: Record<string, string> = {
  "olivia-bridge": "브릿지",
  "photo-retouching": "사진보정",
  "person-select": "사진선택",
  "video-studio": "영상",
  documents: "문서함",
};

export function DesktopDock() {
  const dockRef = useRef<HTMLDivElement>(null);
  const hideTimerRef = useRef<number | null>(null);
  const [layout, setLayout] = useState<{ iconSize: DockIconSize; scrollable: boolean }>({ iconSize: 48, scrollable: false });
  const [revealed, setRevealed] = useState(false);
  const activeWindowId = useOliviaDesktopStore((state) => state.activeWindowId);
  const isGallery = useOliviaDesktopStore((state) => state.activeWindowId === "person-select" && state.windows["person-select"]?.context?.resourceType === "person-select-gallery");
  const openApp = useOliviaDesktopStore((state) => state.openApp);
  const toggleShowDesktop = useOliviaDesktopStore((state) => state.toggleShowDesktop);
  const appChatOpen = useOliviaDesktopUtilityStore((state) => state.appChatOpen);
  const toggleAppChat = useOliviaDesktopUtilityStore((state) => state.toggleAppChat);
  const apps = getDockApps();

  const cancelHide = useCallback(() => {
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
  }, []);

  const scheduleHide = useCallback((delay = 260) => {
    cancelHide();
    hideTimerRef.current = window.setTimeout(() => {
      setRevealed(false);
      hideTimerRef.current = null;
    }, delay);
  }, [cancelHide]);

  useEffect(() => {
    const revealTimer = window.setTimeout(() => setRevealed(true), 480);
    const hideTimer = window.setTimeout(() => setRevealed(false), 2_100);
    return () => {
      window.clearTimeout(revealTimer);
      window.clearTimeout(hideTimer);
      cancelHide();
    };
  }, [cancelHide]);

  useEffect(() => {
    const revealFromEdge = (event: PointerEvent) => {
      if (event.pointerType && event.pointerType !== "mouse" && event.pointerType !== "pen") return;
      const inDockHandle = event.clientY >= window.innerHeight - 28
        && Math.abs(event.clientX - (window.innerWidth / 2)) <= 90;
      if (inDockHandle) {
        cancelHide();
        setRevealed(true);
      } else if (!dockRef.current?.contains(event.target as Node)) {
        scheduleHide(300);
      }
    };
    window.addEventListener("pointermove", revealFromEdge, { passive: true });
    return () => window.removeEventListener("pointermove", revealFromEdge);
  }, [cancelHide, scheduleHide]);

  useEffect(() => {
    const area = dockRef.current?.parentElement;
    if (!area) return;
    const measure = () => setLayout(resolveDockLayout(area.clientWidth, apps.length + 3, 4));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
  }, [apps.length]);

  const open = (appId: string, title: string, width: number, height: number, routeHref?: string) => {
    openApp({ appId, title, width, height, context: createGeneralWindowContext(routeHref) });
    scheduleHide(900);
  };
  const style = { "--dock-icon-size": `${layout.iconSize}px` } as CSSProperties;

  return (
    <div
      className={`${styles.dockReveal} ${revealed ? styles.dockRevealOpen : ""}`}
      onFocusCapture={() => { cancelHide(); setRevealed(true); }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) scheduleHide();
      }}
    >
      <button type="button" className={styles.dockHint} onClick={() => { cancelHide(); setRevealed(true); }} aria-label="Dock 열기" />
      <div ref={dockRef} className={`${styles.dock} ${layout.scrollable ? styles.dockScrollable : ""}`} style={style} role="toolbar" aria-label="Dock" onPointerEnter={() => { cancelHide(); setRevealed(true); }} onPointerLeave={() => scheduleHide()}>
        <button
          type="button"
          className={`${styles.dockButton} ${activeWindowId === null ? styles.active : ""}`}
          onPointerUp={(event) => event.currentTarget.blur()}
          onClick={() => {
            if (activeWindowId) toggleShowDesktop();
            scheduleHide(900);
          }}
          aria-label="홈"
          aria-current={activeWindowId === null ? "page" : undefined}
        >
          <span className={styles.dockGlyph} aria-hidden="true">
            <Home size={Math.min(24, Math.round(layout.iconSize * .55))} strokeWidth={1.75} />
          </span>
          <span className={styles.dockLabel}>홈</span>
        </button>
        {apps.map((app, index) => {
          const label = isGallery && app.id === "person-select" ? "사진공유" : DOCK_LABELS[app.id] ?? app.title;
          return (
          <div className={styles.dockItemGroup} key={app.id}>
            {index === 2 || index === 5 ? <span className={styles.dockDivider} aria-hidden="true" /> : null}
            <button type="button" className={`${styles.dockButton} ${activeWindowId === app.id ? styles.active : ""}`} onPointerUp={(event) => event.currentTarget.blur()} onClick={() => open(app.id, app.title, app.defaultSize.width, app.defaultSize.height, app.route)} aria-label={label}>
              <span className={styles.dockGlyph} aria-hidden="true">{(() => {
                const Icon = DOCK_ICONS[app.id] ?? FileText;
                return <Icon size={Math.min(24, Math.round(layout.iconSize * .55))} strokeWidth={1.75} />;
              })()}</span>
              <span className={styles.dockLabel}>{label}</span>
            </button>
          </div>
          );
        })}
        <span className={styles.dockDivider} aria-hidden="true" />
        <button type="button" className={`${styles.dockButton} ${activeWindowId === "all-apps" ? styles.active : ""}`} onPointerUp={(event) => event.currentTarget.blur()} onClick={() => open("all-apps", "모든 앱", 1240, 780)} aria-label="모든 앱">
          <span className={styles.dockGlyph}><Grid2X2 size={22} strokeWidth={1.75} /></span>
          <span className={styles.dockLabel}>모든 앱</span>
        </button>
        <span className={styles.dockDivider} aria-hidden="true" />
        <button type="button" className={`${styles.dockButton} ${appChatOpen ? styles.active : ""}`} onPointerUp={(event) => event.currentTarget.blur()} onClick={() => { toggleAppChat(); scheduleHide(900); }} aria-label="Olivia">
          <span className={styles.dockGlyph}><MessageCircle size={23} strokeWidth={1.75} /></span>
          <span className={styles.dockLabel}>Olivia</span>
        </button>
      </div>
    </div>
  );
}
