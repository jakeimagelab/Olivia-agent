"use client";

import { useState, type FormEvent } from "react";
import { readApiResponse } from "@/lib/http/apiResponse";
import {
  STATEMENT_RECIPIENT_BUSINESS_FIELDS,
  type StatementRecipientBusiness,
} from "@/lib/quote/transactionStatementDetails";
import styles from "./TransactionStatement.module.css";

type RecipientRevision = { recipient: StatementRecipientBusiness; updatedAt: string };

export function TransactionStatementRecipientForm({
  endpoint,
  initialRecipient,
  updatedAt,
  disabled,
  onSaved,
  onBlockingChange,
}: {
  endpoint: string;
  initialRecipient: StatementRecipientBusiness;
  updatedAt: string;
  disabled?: boolean;
  onSaved?: (recipient: StatementRecipientBusiness, updatedAt: string) => void;
  onBlockingChange?: (blocking: boolean) => void;
}) {
  const [saved, setSaved] = useState<RecipientRevision>({ recipient: initialRecipient, updatedAt });
  const [draft, setDraft] = useState(initialRecipient);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  function hasChanges(recipient: StatementRecipientBusiness) {
    return STATEMENT_RECIPIENT_BUSINESS_FIELDS.some(({ key }) => recipient[key] !== saved.recipient[key]);
  }

  const dirty = hasChanges(draft);

  function updateField(key: keyof StatementRecipientBusiness, value: string) {
    const next = { ...draft, [key]: value };
    setDraft(next);
    setNotice("");
    setError("");
    onBlockingChange?.(hasChanges(next));
  }

  function discardChanges() {
    setDraft(saved.recipient);
    setError("");
    onBlockingChange?.(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dirty || saving || disabled) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipient: draft, updatedAt: saved.updatedAt }),
      });
      const result = await readApiResponse<RecipientRevision>(response, "사업자 정보 저장");
      setSaved(result);
      setDraft(result.recipient);
      setNotice("사업자 정보를 저장했습니다. PDF에서 확인할 수 있습니다.");
      onSaved?.(result.recipient, result.updatedAt);
      onBlockingChange?.(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "사업자 정보를 저장하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <details className={styles.recipientDetails}>
      <summary>사업자 정보 입력</summary>
      <form className={styles.recipientForm} onSubmit={(event) => void submit(event)}>
        <p className={styles.message}>공급받는자 정보를 확인하고 필요한 항목을 입력해 주세요.</p>
        <fieldset className={styles.partyPanel} disabled={disabled || saving}>
          <legend>공급받는자</legend>
          <div className={styles.businessFields}>
            {STATEMENT_RECIPIENT_BUSINESS_FIELDS.map(({ key, label, max }) => (
              <label className={styles.field} data-wide={key === "address" || undefined} key={key}>
                <span>{label}</span>
                <input
                  autoComplete={key === "name" ? "organization" : key === "address" ? "street-address" : undefined}
                  inputMode={key === "businessNumber" ? "numeric" : undefined}
                  maxLength={max}
                  required={key === "name"}
                  value={draft[key]}
                  onChange={(event) => updateField(key, event.target.value)}
                />
              </label>
            ))}
          </div>
        </fieldset>
        {notice && <p className={styles.message} role="status">{notice}</p>}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <div className={styles.actions}>
          <button className={styles.secondary} type="submit" disabled={disabled || saving || !dirty}>
            {saving ? "저장 중…" : "사업자 정보 저장"}
          </button>
          {dirty && <button className={styles.secondary} type="button" disabled={disabled || saving} onClick={discardChanges}>변경 취소</button>}
        </div>
      </form>
    </details>
  );
}
