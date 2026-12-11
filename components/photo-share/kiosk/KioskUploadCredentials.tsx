"use client";

import { useState } from "react";
import { Copy } from "lucide-react";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";
import { KIOSK_API } from "@/lib/photo-share/kiosk/types";

export function KioskUploadCredentials({ projectId, token }: { projectId: string; token?: string }) {
  const [copied, setCopied] = useState<"url" | "token" | "failed" | null>(null);
  const path = KIOSK_API + "/" + projectId + "/ingest";
  const url = typeof window === "undefined" ? path : new URL(path, window.location.origin).href;

  async function copy(value: string, field: "url" | "token") {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(field);
    } catch {
      setCopied("failed");
    }
  }

  return (
    <div className={styles.formGrid}>
      <label className={styles.field}>
        업로드 주소
        <input className={styles.input} value={url} readOnly onFocus={(event) => event.currentTarget.select()} />
      </label>
      <div className={styles.formActions}>
        <button type="button" className={styles.secondary} onClick={() => void copy(url, "url")}><Copy size={14} /> 주소 복사</button>
      </div>
      {token && (
        <>
          <label className={styles.field}>
            업로드 토큰
            <input className={styles.input} value={token} readOnly onFocus={(event) => event.currentTarget.select()} />
          </label>
          <div className={styles.formActions}>
            <button type="button" className={styles.secondary} onClick={() => void copy(token, "token")}><Copy size={14} /> 토큰 복사</button>
          </div>
          <p className={styles.fieldFull + " " + styles.muted}>
            토큰은 발급 시에만 표시됩니다. 노트북 업로더에 복사해 두세요.
          </p>
        </>
      )}
      {copied && (
        <span className={styles.fieldFull + " " + styles.muted} role="status">
          {copied === "failed" ? "입력칸에서 값을 선택해 복사해 주세요." : copied === "url" ? "주소를 복사했습니다." : "토큰을 복사했습니다."}
        </span>
      )}
    </div>
  );
}
