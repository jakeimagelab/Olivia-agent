"use client";

import { useCallback, useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { TransactionStatementPdfPreview } from "@/components/quote/TransactionStatementPdfPreview";
import styles from "./DocumentMail.module.css";

export default function ReceivedStatementDetails({ pdf, children }: { pdf: string; children?: ReactNode }) {
  const [opened, setOpened] = useState(false);
  const mountAfterOpening = useCallback((details: HTMLDetailsElement | null) => {
    if (details?.open) setOpened(true);
  }, []);

  return <details className={styles.statementRecipient} ref={mountAfterOpening}
    onToggle={(event) => mountAfterOpening(event.currentTarget)}>
    <summary>내용 확인</summary>
    {opened ? <>
      {children ?? <TransactionStatementPdfPreview source={`${pdf}&inline=1`} />}
      <a className={styles.button} href={`${pdf}&download=1`} aria-label="거래명세서 PDF 다운로드">
        <Download size={14} aria-hidden /> PDF 다운로드
      </a>
    </> : null}
  </details>;
}
