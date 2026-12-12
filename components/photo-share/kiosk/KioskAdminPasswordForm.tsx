"use client";

import { useId, useState, type FormEvent } from "react";
import { ApiResponseError, readApiResponse } from "@/lib/http/apiResponse";
import { KIOSK_API } from "@/lib/photo-share/kiosk/types";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";
import adminStyles from "./KioskAdmin.module.css";

export function KioskAdminPasswordForm({ onAuthenticated, loading = false }: {
  onAuthenticated: () => void;
  loading?: boolean;
}) {
  const errorId = useId();
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const busy = loading || submitting;

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !password) return;
    setError("");
    setSubmitting(true);
    try {
      const response = await fetch(KIOSK_API + "/admin-session", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }),
      });
      await readApiResponse(response, "관리자 비밀번호 확인");
      setPassword("");
      onAuthenticated();
    } catch (cause) {
      setError(cause instanceof ApiResponseError ? cause.message : "연결을 확인하고 다시 시도해 주세요.");
    } finally {
      setSubmitting(false);
    }
  }

  return <form className={adminStyles.passwordForm} onSubmit={confirm} aria-label="키오스크 관리자 확인" aria-busy={busy}>
    <div className={adminStyles.passwordFields}>
      <label className={styles.field}>
        관리자 비밀번호
        <input className={styles.input} type="password" autoComplete="current-password" name="password" required
          value={password} disabled={busy} aria-describedby={error ? errorId : undefined}
          onChange={(event) => { setPassword(event.target.value); setError(""); }} />
      </label>
      <button type="submit" className={styles.primary} disabled={busy || !password}>{busy ? "확인 중…" : "확인"}</button>
    </div>
    {error ? <p id={errorId} className={styles.warning} role="alert">{error}</p> : null}
  </form>;
}
