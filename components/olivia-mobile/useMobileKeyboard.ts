"use client";

import { useEffect } from "react";

/** 이보다 많이 줄어들면 주소창이 아니라 키보드가 올라온 것으로 본다. */
const KEYBOARD_MIN_PX = 120;

/** 키보드가 가린 높이를 문서에 적어, 아래에 붙은 입력칸이 그 위로 올라오고 아래 탭이 비켜나게 한다. */
export function useMobileKeyboard() {
  useEffect(() => {
    const viewport = window.visualViewport;
    const root = document.documentElement;
    if (!viewport) return;
    const update = () => {
      const covered = Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
      const open = window.innerHeight - viewport.height > KEYBOARD_MIN_PX;
      root.style.setProperty("--mobile-keyboard", `${covered}px`);
      if (open) root.dataset.mobileKeyboard = "open";
      else delete root.dataset.mobileKeyboard;
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update, { passive: true });
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
      root.style.removeProperty("--mobile-keyboard");
      delete root.dataset.mobileKeyboard;
    };
  }, []);
}
