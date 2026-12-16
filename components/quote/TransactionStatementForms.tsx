"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Download, FileText, ZoomIn, ZoomOut } from "lucide-react";
import { SignaturePad } from "@/components/ui/SignaturePad";
import type { StatementReceiptMode, StatementRecipientBusiness } from "@/lib/quote/transactionStatementDetails";
import styles from "./TransactionStatement.module.css";
import { TransactionStatementRecipientForm } from "./TransactionStatementReceiptBusiness";
import { TransactionStatementPdfPreview } from "./TransactionStatementPdfPreview";

async function submitJson(url: string, data: Record<string, unknown>) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.ok) throw new Error(result?.error || "요청을 처리하지 못했습니다.");
  return result;
}

type Receipt = { confirmedAt: string; confirmedBy: string; signed?: boolean };

export function TransactionStatementReceiptForm({
  endpoint,
  initialReceipt,
  mode,
  recipient,
  initialUpdatedAt,
}: {
  endpoint: string;
  initialReceipt: Receipt | null;
  mode: StatementReceiptMode;
  recipient: StatementRecipientBusiness;
  initialUpdatedAt?: string;
}) {
  const router = useRouter();
  const [updatedAt, setUpdatedAt] = useState(initialUpdatedAt);
  const [businessChangesPending, setBusinessChangesPending] = useState(false);
  const [receipt, setReceipt] = useState(initialReceipt);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [signature, setSignature] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [renderedPdf, setRenderedPdf] = useState<string>();
  const [actualSize, setActualSize] = useState(false);
  const signing = mode === "sign";
  const pdfSource = updatedAt ? `${endpoint}?revision=${encodeURIComponent(updatedAt)}` : `${endpoint}?preview=1`;
  const pdfReady = renderedPdf === pdfSource;
  const readyToConfirm = pdfReady && !businessChangesPending && !saving;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!readyToConfirm) return;
    const name = new FormData(event.currentTarget).get("name");
    setSaving(true);
    setError("");
    try {
      const result = await submitJson(endpoint, signing ? { name, signatureDataUrl: signature, acknowledged, updatedAt } : { name, updatedAt });
      setReceipt({ confirmedAt: result.confirmedAt, confirmedBy: result.confirmedBy, signed: result.signed });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "수신확인을 저장하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  }

  const visibleReceipt = receipt ?? initialReceipt;
  if (visibleReceipt) return <div className={styles.form}>
    <p className={styles.message} role="status">
      {visibleReceipt.signed ? "서명 완료" : "수신확인 완료"} · {visibleReceipt.confirmedBy} · {new Date(visibleReceipt.confirmedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}
    </p>
    <div className={styles.actions}><a className={styles.primary} href={`${endpoint}?download=1`}>{visibleReceipt.signed ? "서명본 PDF 다운로드" : "PDF 다운로드"}</a></div>
  </div>;
  return (
    <>
      {updatedAt && <TransactionStatementRecipientForm
        endpoint={endpoint}
        initialRecipient={recipient}
        updatedAt={updatedAt}
        disabled={saving}
        onBlockingChange={setBusinessChangesPending}
        onSaved={(_, revision) => {
          setUpdatedAt(revision);
          setAcknowledged(false);
          setSignature("");
          router.refresh();
        }}
      />}
      <section className={`${styles.pdfPanel} ${styles.receiptPdfPanel}`} aria-label="거래명세서 PDF">
        <div className={styles.pdfToolbar}>
          <h2><FileText size={17} aria-hidden /> PDF 미리보기</h2>
          <div className={styles.actions}>
            <button className={`${styles.secondary} ${styles.receiptZoomButton}`} type="button" onClick={() => setActualSize((value) => !value)}
              aria-pressed={actualSize} disabled={!pdfReady}>
              {actualSize ? <ZoomOut size={16} aria-hidden /> : <ZoomIn size={16} aria-hidden />}
              {actualSize ? "화면 맞춤" : "확대"}
            </button>
            <a className={styles.secondary} href={`${pdfSource}&download=1`}>
              <Download size={16} aria-hidden /> PDF 다운로드
            </a>
          </div>
        </div>
        <TransactionStatementPdfPreview source={pdfSource} receiptView={actualSize ? "actual" : "fit"} onReady={setRenderedPdf} />
      </section>
      <form className={styles.form} onSubmit={(event) => void submit(event)}>
        <h2 className={styles.receiptFormTitle}>{signing ? "거래명세서 서명" : "거래명세서 수신확인"}</h2>
        <label className={styles.field}>{signing ? "서명자 이름" : "확인자 이름"}<input name="name" autoComplete="name" maxLength={80} required /></label>
        {signing ? <>
          <label className={styles.check}>
            <input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} required disabled={!readyToConfirm} />
            위 거래명세서 내용을 확인했습니다.
          </label>
          <SignaturePad key={updatedAt} className={styles.signaturePad} onChange={setSignature} disabled={!readyToConfirm} />
        </> : null}
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
        {businessChangesPending && <p className={styles.message}>작성한 사업자 정보를 저장하거나 변경을 취소해 주세요.</p>}
        <div className={styles.actions}><button className={styles.primary} type="submit" disabled={!readyToConfirm || (signing && (!signature || !acknowledged))}>
          {saving ? "저장 중…" : signing ? "서명 제출" : "확인했습니다"}
        </button></div>
      </form>
    </>
  );
}
