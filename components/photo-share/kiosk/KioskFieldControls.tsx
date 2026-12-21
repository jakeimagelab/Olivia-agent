"use client";

import { Maximize, Minimize } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { KioskOrientation } from "./KioskStandby";
import css from "./KioskFieldControls.module.css";

const CORNER_SIZE = 60;
const HOLD_MS = 3_000;
const MENU_IDLE_MS = 10_000;
const FULLSCREEN_EVENTS = ["fullscreenchange", "webkitfullscreenchange"] as const;

export function useScreenWakeLock(enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const wakeLock = navigator.wakeLock;
    if (!wakeLock?.request) return;

    let sentinel: WakeLockSentinel | undefined;
    let disposed = false;
    let requesting = false;
    let retryOnSettled = false;

    async function acquire() {
      if (disposed || document.visibilityState !== "visible" || (sentinel && !sentinel.released)) return;
      if (requesting) {
        retryOnSettled = true;
        return;
      }

      requesting = true;
      try {
        const lock = await wakeLock.request("screen");
        if (disposed || document.visibilityState !== "visible") await lock.release();
        else sentinel = lock;
      } catch {
        // A browser or operating system may decline the wake lock.
      } finally {
        requesting = false;
        if (retryOnSettled) {
          retryOnSettled = false;
          void acquire();
        }
      }
    }

    document.addEventListener("visibilitychange", acquire);
    void acquire();
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", acquire);
      if (sentinel && !sentinel.released) void sentinel.release().catch(() => undefined);
    };
  }, [enabled]);
}

type WebKitDocument = Document & {
  webkitFullscreenElement?: Element;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => void | Promise<void>;
};

type WebKitElement = HTMLElement & {
  webkitRequestFullscreen?: () => void | Promise<void>;
};

function isFullscreenActive() {
  const doc: WebKitDocument = document;
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

function isKioskHomeScreen() {
  const mobileNavigator: Navigator & { standalone?: boolean } = navigator;
  return mobileNavigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches
    || (!isFullscreenActive() && window.matchMedia("(display-mode: fullscreen)").matches);
}

function subscribeFullscreen(callback: () => void) {
  for (const event of FULLSCREEN_EVENTS) document.addEventListener(event, callback);
  return () => {
    for (const event of FULLSCREEN_EVENTS) document.removeEventListener(event, callback);
  };
}

function requestWebKitFullscreen(action: () => void | Promise<void>) {
  const wasActive = isFullscreenActive();
  return new Promise<void>((resolve, reject) => {
    const unsubscribe = subscribeFullscreen(onChange);
    const timeout = window.setTimeout(onError, 2_000);
    document.addEventListener("webkitfullscreenerror", onError);

    function cleanup() {
      window.clearTimeout(timeout);
      unsubscribe();
      document.removeEventListener("webkitfullscreenerror", onError);
    }

    function onChange() {
      if (isFullscreenActive() === wasActive) return;
      cleanup();
      resolve();
    }

    function onError() {
      cleanup();
      reject(new Error("WebKit fullscreen transition failed"));
    }

    try {
      Promise.resolve(action()).then(onChange, onError);
    } catch {
      onError();
    }
  });
}

async function setNativeFullscreen(active: boolean) {
  const doc: WebKitDocument = document;
  const root: WebKitElement = doc.documentElement;
  const exitWebKit = doc.webkitExitFullscreen;
  const enterWebKit = root.webkitRequestFullscreen;
  if (isFullscreenActive() === active) return true;
  if (!active) {
    if (doc.fullscreenElement && doc.exitFullscreen) await doc.exitFullscreen();
    else if (doc.webkitFullscreenElement && exitWebKit) await requestWebKitFullscreen(() => exitWebKit.call(doc));
    else return false;
  } else if (doc.fullscreenEnabled && root.requestFullscreen) await root.requestFullscreen();
  else if (doc.webkitFullscreenEnabled !== false && enterWebKit) await requestWebKitFullscreen(() => enterWebKit.call(root));
  else return false;
  return true;
}

export function useKioskTouchControls(enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const blockGesture = (event: Event) => event.preventDefault();
    const blockPinch = (event: TouchEvent) => {
      if (event.touches.length > 1) event.preventDefault();
    };
    const blockWheelZoom = (event: WheelEvent) => {
      if (event.ctrlKey) event.preventDefault();
    };
    const startFullscreen = (event: TouchEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-kiosk-fullscreen-control]")) return;
      void setNativeFullscreen(true).catch(() => undefined);
    };
    const gestures = ["gesturestart", "gesturechange", "gestureend"];
    const safari = navigator.vendor === "Apple Computer, Inc."
      && /Safari\//.test(navigator.userAgent) && !/(CriOS|FxiOS|EdgiOS|OPiOS)\//.test(navigator.userAgent);

    for (const event of gestures) document.addEventListener(event, blockGesture, { passive: false });
    document.addEventListener("touchmove", blockPinch, { passive: false });
    document.addEventListener("wheel", blockWheelZoom, { passive: false });
    if (safari && window.self === window.top && !isKioskHomeScreen()) {
      document.addEventListener("touchend", startFullscreen, { once: true, passive: true, capture: true });
    }
    return () => {
      for (const event of gestures) document.removeEventListener(event, blockGesture);
      document.removeEventListener("touchmove", blockPinch);
      document.removeEventListener("wheel", blockWheelZoom);
      document.removeEventListener("touchend", startFullscreen, true);
    };
  }, [enabled]);
}

export function useKioskFullscreen() {
  const active = useSyncExternalStore(subscribeFullscreen, isFullscreenActive, () => false);
  const working = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const clearError = useCallback(() => setError(""), []);

  const change = useCallback(async (next: boolean) => {
    if (working.current) return false;
    working.current = true;
    setPending(true);
    clearError();
    try {
      if (await setNativeFullscreen(next)) return true;
      setError("이 브라우저에서는 전체화면 전환을 지원하지 않습니다.");
    } catch {
      setError("전체화면을 전환하지 못했습니다.");
    } finally {
      working.current = false;
      setPending(false);
    }
    return false;
  }, [clearError]);

  const toggle = useCallback(() => change(!isFullscreenActive()), [change]);
  const enter = useCallback(() => change(true), [change]);

  return { active, pending, error, toggle, enter, clearError };
}

type FullscreenControls = { fullscreen: ReturnType<typeof useKioskFullscreen> };
type OrientationControls = {
  orientation?: KioskOrientation;
  onOrientationChange?: (orientation: KioskOrientation) => void;
};

function KioskOrientationSelect({ orientation, onOrientationChange }: OrientationControls) {
  if (!orientation || !onOrientationChange) return null;
  return (
    <label className={css.orientation}>
      <span>화면 방향</span>
      <select value={orientation} onChange={(event) => onOrientationChange(event.currentTarget.value as KioskOrientation)}>
        <option value="auto">자동</option>
        <option value="portrait">세로</option>
        <option value="landscape">가로</option>
      </select>
    </label>
  );
}

function KioskFullscreenStatus({ fullscreen }: FullscreenControls) {
  if (!fullscreen.pending && !fullscreen.error) return null;
  return <p className={css.error} role="status">{fullscreen.pending ? "전체화면 전환 중…" : fullscreen.error}</p>;
}

export function KioskViewportControls({ fullscreen, orientation, onOrientationChange, className }: FullscreenControls & OrientationControls & {
  className?: string;
}) {
  const FullscreenIcon = fullscreen.active ? Minimize : Maximize;
  return (
    <div className={className ? css.viewportControls + " " + className : css.viewportControls} aria-label="화면 설정" role="group">
      <div className={css.viewportActions}>
        <KioskOrientationSelect orientation={orientation} onOrientationChange={onOrientationChange} />
        <button type="button" data-kiosk-fullscreen-control disabled={fullscreen.pending} onClick={() => void fullscreen.toggle()}>
          <FullscreenIcon size={16} aria-hidden="true" />
          {fullscreen.active ? "전체화면 종료" : "전체화면"}
        </button>
      </div>
      <KioskFullscreenStatus fullscreen={fullscreen} />
    </div>
  );
}

function inCorner({ clientX, clientY }: PointerEvent, trigger: HTMLButtonElement | null) {
  const rect = trigger?.getBoundingClientRect();
  const left = rect && rect.left > 8 ? rect.left : 0;
  const top = rect && rect.top > 8 ? rect.top : 0;
  return clientX >= 0 && clientX < left + CORNER_SIZE && clientY >= 0 && clientY < top + CORNER_SIZE;
}

export function KioskConnectionDot() {
  return <span className={css.connectionDot} role="img" aria-label="키오스크 연결 상태 확인 필요" />;
}

export default function KioskFieldControls({ onRefresh, onStandby, onPlayFinale, fullscreen, orientation, onOrientationChange }:
  FullscreenControls & OrientationControls & { onRefresh?: () => void; onStandby: () => void; onPlayFinale?: () => void }) {
  const menu = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { clearError } = fullscreen;

  useEffect(() => {
    let press: { id: number; x: number; y: number; timer: ReturnType<typeof setTimeout> } | undefined;
    let suppressHoldClick = false;

    function cancelPress() {
      clearTimeout(press?.timer);
      press = undefined;
    }

    function start(event: PointerEvent) {
      if (!event.isPrimary || event.button !== 0) return;
      cancelPress();
      suppressHoldClick = false;
      if (menu.current?.open || !inCorner(event, trigger.current)) return;
      press = {
        id: event.pointerId, x: event.clientX, y: event.clientY,
        timer: setTimeout(() => {
          press = undefined;
          suppressHoldClick = true;
          clearError();
          setOpen(true);
        }, HOLD_MS),
      };
    }

    function move(event: PointerEvent) {
      if (press?.id !== event.pointerId) return;
      if (!inCorner(event, trigger.current) || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 12) cancelPress();
    }

    function end(event: PointerEvent) {
      if (event.pointerId === press?.id) cancelPress();
    }

    function leave(event: PointerEvent) {
      if (!event.relatedTarget) end(event);
    }

    function suppressClick(event: MouseEvent) {
      if (!suppressHoldClick || event.detail === 0) return;
      suppressHoldClick = false;
      event.preventDefault();
      event.stopPropagation();
    }

    function suppressCallout(event: MouseEvent) {
      if (press || suppressHoldClick) event.preventDefault();
    }

    document.addEventListener("pointerdown", start, true);
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", end, true);
    document.addEventListener("pointercancel", end, true);
    document.addEventListener("pointerout", leave, true);
    document.addEventListener("click", suppressClick, true);
    document.addEventListener("contextmenu", suppressCallout, true);
    document.addEventListener("visibilitychange", cancelPress);
    window.addEventListener("blur", cancelPress);
    return () => {
      cancelPress();
      document.removeEventListener("pointerdown", start, true);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", end, true);
      document.removeEventListener("pointercancel", end, true);
      document.removeEventListener("pointerout", leave, true);
      document.removeEventListener("click", suppressClick, true);
      document.removeEventListener("contextmenu", suppressCallout, true);
      document.removeEventListener("visibilitychange", cancelPress);
      window.removeEventListener("blur", cancelPress);
    };
  }, [clearError]);

  useEffect(() => {
    const dialog = menu.current;
    if (!dialog || !open) return;
    dialog.showModal();

    let timeout: ReturnType<typeof setTimeout>;
    function refreshTimeout() {
      clearTimeout(timeout);
      timeout = setTimeout(() => setOpen(false), MENU_IDLE_MS);
    }

    refreshTimeout();
    const gestures = ["pointerdown", "pointermove", "keydown"] as const;
    for (const event of gestures) dialog.addEventListener(event, refreshTimeout);
    return () => {
      clearTimeout(timeout);
      for (const event of gestures) dialog.removeEventListener(event, refreshTimeout);
      if (dialog.open) dialog.close();
    };
  }, [open]);

  async function switchFullscreen() {
    if (await fullscreen.toggle()) setOpen(false);
  }

  return (
    <>
      <button ref={trigger} className={css.keyboardTrigger} type="button" onClick={() => {
        clearError();
        setOpen(true);
      }}>키오스크 운영 메뉴</button>
      <dialog ref={menu} className={css.menu} aria-label="키오스크 운영 메뉴" onCancel={(event) => {
        event.preventDefault();
        setOpen(false);
      }}>
        <div className={css.actions}>
          {onRefresh && <button type="button" className={onPlayFinale ? undefined : css.primary}
            onClick={() => { onRefresh(); setOpen(false); }}>지금 새로고침</button>}
          {onPlayFinale && <button type="button" className={css.primary} disabled={fullscreen.pending}
            onClick={() => { onPlayFinale(); setOpen(false); }}>피날레 재생</button>}
          <button type="button" onClick={() => { onStandby(); setOpen(false); }}>대기화면으로</button>
          <KioskOrientationSelect orientation={orientation} onOrientationChange={onOrientationChange} />
          <button type="button" data-kiosk-fullscreen-control disabled={fullscreen.pending} onClick={() => void switchFullscreen()}>
            {fullscreen.active ? "전체화면 종료" : "전체화면 전환"}
          </button>
          <KioskFullscreenStatus fullscreen={fullscreen} />
          {open && !isKioskHomeScreen() && <p className={css.error}>홈 화면에 추가해서 실행하세요</p>}
          <button type="button" className={css.close} onClick={() => setOpen(false)}>닫기</button>
        </div>
      </dialog>
    </>
  );
}
