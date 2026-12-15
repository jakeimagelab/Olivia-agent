"use client";

import { useEffect, useRef, useState } from "react";
import css from "./KioskFieldControls.module.css";

const CORNER_SIZE = 60;
const HOLD_MS = 3_000;
const MENU_IDLE_MS = 10_000;

function useScreenWakeLock() {
  useEffect(() => {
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
  }, []);
}

type WebKitDocument = Document & {
  webkitFullscreenElement?: Element;
  webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => void | Promise<void>;
};

type WebKitElement = HTMLElement & {
  webkitRequestFullscreen?: () => void | Promise<void>;
};

async function toggleFullscreen() {
  const doc: WebKitDocument = document;
  const root: WebKitElement = doc.documentElement;
  if (doc.fullscreenElement) await doc.exitFullscreen();
  else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) await doc.webkitExitFullscreen();
  else if (doc.fullscreenEnabled && root.requestFullscreen) await root.requestFullscreen();
  else if (doc.webkitFullscreenEnabled !== false && root.webkitRequestFullscreen) await root.webkitRequestFullscreen();
  else return false;
  return true;
}

function inCorner({ clientX, clientY }: PointerEvent) {
  return clientX >= 0 && clientX < CORNER_SIZE && clientY >= 0 && clientY < CORNER_SIZE;
}

export function KioskConnectionDot() {
  return <span className={css.connectionDot} role="img" aria-label="키오스크 연결 상태 확인 필요" />;
}

export default function KioskFieldControls({ onRefresh, onStandby }: { onRefresh: () => void; onStandby: () => void }) {
  useScreenWakeLock();
  const menu = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState("");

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
      if (menu.current?.open || !inCorner(event)) return;
      press = {
        id: event.pointerId, x: event.clientX, y: event.clientY,
        timer: setTimeout(() => {
          press = undefined;
          suppressHoldClick = true;
          setFullscreenError("");
          setOpen(true);
        }, HOLD_MS),
      };
    }

    function move(event: PointerEvent) {
      if (press?.id !== event.pointerId) return;
      if (!inCorner(event) || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 12) cancelPress();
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
  }, []);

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

  async function fullscreen() {
    try {
      if (await toggleFullscreen()) setOpen(false);
      else setFullscreenError("이 브라우저에서는 전체화면 전환을 지원하지 않습니다.");
    } catch {
      setFullscreenError("전체화면을 전환하지 못했습니다.");
    }
  }

  return (
    <>
      <button className={css.keyboardTrigger} type="button" onClick={() => {
        setFullscreenError("");
        setOpen(true);
      }}>키오스크 운영 메뉴</button>
      <dialog ref={menu} className={css.menu} aria-label="키오스크 운영 메뉴" onCancel={(event) => {
        event.preventDefault();
        setOpen(false);
      }}>
        <div className={css.actions}>
          <button type="button" className={css.primary} onClick={() => { onRefresh(); setOpen(false); }}>지금 새로고침</button>
          <button type="button" onClick={() => { onStandby(); setOpen(false); }}>대기화면으로</button>
          <button type="button" onClick={() => void fullscreen()}>전체화면 전환</button>
          {fullscreenError && <p className={css.error} role="status">{fullscreenError}</p>}
          <button type="button" className={css.close} onClick={() => setOpen(false)}>닫기</button>
        </div>
      </dialog>
    </>
  );
}
