"use client";

import { useEffect, useState } from "react";
import { Play, Square } from "lucide-react";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";
import { ApiResponseError, readApiResponse } from "@/lib/http/apiResponse";
import type { KioskPresentationMode, KioskPresentationCommand } from "@/lib/photo-share/kiosk/types";
import adminStyles from "./KioskAdmin.module.css";

const commandLabels = {
  finale: "피날레 재생",
  standby: "대기화면 복귀",
} satisfies Record<KioskPresentationMode, string>;

type CommandResponse = KioskPresentationCommand & { ok: true };

export function KioskScreenController({ endpoint, setAuthRequired }: {
  endpoint: string;
  setAuthRequired: (required: boolean) => void;
}) {
  const [latest, setLatest] = useState<KioskPresentationCommand | null>(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState<KioskPresentationMode | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();

    async function loadLastCommand() {
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        const command = await readApiResponse<CommandResponse>(response, "최근 스크린 명령");
        if (!controller.signal.aborted) setLatest(command);
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiResponseError && cause.status === 401) setAuthRequired(true);
        else setError(cause instanceof ApiResponseError ? cause.message : "최근 스크린 명령을 불러오지 못했습니다.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }

    void loadLastCommand();
    return () => controller.abort();
  }, [endpoint, setAuthRequired]);

  async function sendCommand(mode: KioskPresentationMode) {
    if (sending || loading) return;
    setSending(mode);
    setMessage("");
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      const command = await readApiResponse<CommandResponse>(response, "스크린 명령");
      setLatest(command);
      setMessage(commandLabels[command.mode] + " 명령을 접수했습니다.");
    } catch (cause) {
      if (cause instanceof ApiResponseError && cause.status === 401) setAuthRequired(true);
      else setError(cause instanceof ApiResponseError ? cause.message : "스크린 명령을 확인하지 못했습니다. 다시 시도해 주세요.");
    } finally {
      setSending(null);
    }
  }

  const status = sending ? commandLabels[sending] + " 명령을 보내고 있습니다."
    : loading ? "최근 스크린 명령을 확인하고 있습니다."
      : message || (latest?.commandId ? "최근 명령 · " + commandLabels[latest.mode] : "");

  return (
    <div className={adminStyles.screenController}>
      <div className={adminStyles.screenActions}>
        <button type="button" className={styles.primary} disabled={loading || sending !== null}
          onClick={() => void sendCommand("finale")}>
          <Play size={17} aria-hidden="true" /> 피날레 재생
        </button>
        <button type="button" className={styles.secondary} disabled={loading || sending !== null}
          onClick={() => void sendCommand("standby")}>
          <Square size={16} aria-hidden="true" /> 대기화면으로
        </button>
      </div>
      <p className={styles.muted} role="status">{status}</p>
      {error && <div className={styles.warning} role="alert">{error}</div>}
    </div>
  );
}
