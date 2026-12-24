"use client";

import { useEffect } from "react";
import { checkHomeAsksNow, HOME_ASK_INTERVAL_MS, HOME_STATUS_CHANGED_EVENT } from "@/lib/olivia/homeAskClient";
import { useOliviaRuntimeStatus } from "./OliviaRuntimeStatusProvider";

/** 홈에 들어올 때와 10분마다 물어볼 것이 있는지 확인한다. */
export function useHomeAsks() {
  const { refresh } = useOliviaRuntimeStatus();

  useEffect(() => {
    let lastCheckedAt = 0;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      lastCheckedAt = Date.now();
      void checkHomeAsksNow().catch((error) => { console.error("[OLIVIA] 먼저 묻기 확인 실패", error); });
    };
    // 화면을 가려 둔 동안 지나간 확인은 다시 볼 때 바로 한다.
    const onVisible = () => { if (Date.now() - lastCheckedAt >= HOME_ASK_INTERVAL_MS) check(); };
    check();
    const timer = window.setInterval(check, HOME_ASK_INTERVAL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  useEffect(() => {
    const onChanged = () => { void refresh({ force: true }); };
    window.addEventListener(HOME_STATUS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(HOME_STATUS_CHANGED_EVENT, onChanged);
  }, [refresh]);
}
