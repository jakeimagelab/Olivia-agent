"use client";

import { useEffect, useState } from "react";
import { readApiResponse } from "@/lib/http/apiResponse";
import { KIOSK_API, type KioskPresentationCommand } from "@/lib/photo-share/kiosk/types";

const POLL_MS = 1_500;
const RETRY_MS = 5_000;
const REQUEST_TIMEOUT_MS = 4_000;

export function useKioskPresentationCommand(slug: string | null) {
  const [current, setCurrent] = useState<{ slug: string; command: KioskPresentationCommand } | null>(null);
  useEffect(() => {
    if (!slug) return;
    const projectSlug = slug;
    const url = KIOSK_API + "/public/" + encodeURIComponent(projectSlug) + "/presentation";
    let disposed = false;
    let request: AbortController;
    let timer: ReturnType<typeof setTimeout>;

    async function poll() {
      let delay = POLL_MS;
      request = new AbortController();
      const timeout = setTimeout(() => request.abort(), REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(url, { cache: "no-store", signal: request.signal });
        const command = await readApiResponse<KioskPresentationCommand>(response, "스크린 제어 상태");
        if (disposed) return;
        setCurrent((previous) => previous?.slug === projectSlug && previous.command.commandId === command.commandId
          ? previous
          : { slug: projectSlug, command });
      } catch {
        delay = RETRY_MS;
      } finally {
        clearTimeout(timeout);
        if (!disposed) timer = setTimeout(poll, delay);
      }
    }

    void poll();
    return () => {
      disposed = true;
      request.abort();
      clearTimeout(timer);
    };
  }, [slug]);

  return current?.slug === slug ? current.command : null;
}
