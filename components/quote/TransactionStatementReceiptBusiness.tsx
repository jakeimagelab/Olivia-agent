"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { readApiResponse } from "@/lib/http/apiResponse";
import {
  STATEMENT_RECIPIENT_BUSINESS_FIELDS,
  type StatementRecipientBusiness,
} from "@/lib/quote/transactionStatementDetails";
import styles from "./TransactionStatement.module.css";

type RecipientRevision = { recipient: StatementRecipientBusiness; updatedAt: string };
type Editor = {
  sheet: HTMLElement;
  actions: HTMLElement;
  inputs: Map<keyof StatementRecipientBusiness, HTMLInputElement>;
};

function differs(draft: StatementRecipientBusiness, saved: StatementRecipientBusiness) {
  return STATEMENT_RECIPIENT_BUSINESS_FIELDS.some(({ key }) => draft[key] !== saved[key]);
}

export function TransactionStatementRecipientForm({
  endpoint,
  editorHtml,
  initialRecipient,
  updatedAt,
  disabled,
  onSaved,
  onBlockingChange,
  onReady,
}: {
  endpoint: string;
  editorHtml: string;
  initialRecipient: StatementRecipientBusiness;
  updatedAt: string;
  disabled?: boolean;
  onSaved?: (recipient: StatementRecipientBusiness, updatedAt: string) => void;
  onBlockingChange?: (blocking: boolean) => void;
  onReady?: (ready: boolean) => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [saved, setSaved] = useState<RecipientRevision>({ recipient: initialRecipient, updatedAt });
  const [draft, setDraft] = useState(initialRecipient);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const dirty = differs(draft, saved.recipient);

  const attachEditor = useCallback(() => {
    const doc = frameRef.current?.contentDocument;
    const sheet = doc?.querySelector<HTMLElement>(".statement-sheet");
    const actions = doc?.querySelector<HTMLElement>("[data-recipient-actions]");
    if (!doc || !sheet || !actions) return;
    if (!doc.querySelector("[data-statement-font]")) {
      const font = doc.createElement("style");
      const fontUrl = new URL("../../lib/olivia/fonts/NanumSquare-Regular.ttf", import.meta.url).href;
      font.dataset.statementFont = "";
      font.textContent = `@font-face{font-family:"Statement Korean";src:url("${fontUrl}") format("truetype");font-display:swap}`;
      doc.head.append(font);
    }
    const inputs = new Map<keyof StatementRecipientBusiness, HTMLInputElement>();
    for (const { key } of STATEMENT_RECIPIENT_BUSINESS_FIELDS) {
      const input = sheet.querySelector<HTMLInputElement>(`input[data-recipient-field="${key}"]`);
      if (input) inputs.set(key, input);
    }
    if (inputs.size === STATEMENT_RECIPIENT_BUSINESS_FIELDS.length) setEditor({ sheet, actions, inputs });
  }, []);

  useLayoutEffect(attachEditor, [attachEditor]);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!editor || !frame) return;
    const fitHeight = () => {
      const borderHeight = frame.offsetHeight - frame.clientHeight;
      frame.style.height = `${Math.ceil(editor.sheet.getBoundingClientRect().height + borderHeight)}px`;
    };
    fitHeight();
    const observer = new ResizeObserver(fitHeight);
    observer.observe(editor.sheet);
    onReady?.(true);
    return () => {
      observer.disconnect();
      onReady?.(false);
    };
  }, [editor, onReady]);

  useLayoutEffect(() => {
    if (!editor) return;
    const readInputs = () => {
      const next = { ...saved.recipient };
      for (const [key, input] of editor.inputs) next[key] = input.value;
      setDraft(next);
      setNotice("");
      setError("");
      onBlockingChange?.(differs(next, saved.recipient));
    };
    editor.sheet.addEventListener("input", readInputs);
    return () => editor.sheet.removeEventListener("input", readInputs);
  }, [editor, saved.recipient, onBlockingChange]);

  useLayoutEffect(() => {
    if (!editor) return;
    for (const [key, input] of editor.inputs) {
      if (input.value !== draft[key]) input.value = draft[key];
      input.readOnly = Boolean(disabled || saving);
    }
  }, [editor, draft, disabled, saving]);

  function discardChanges() {
    setDraft(saved.recipient);
    setError("");
    onBlockingChange?.(false);
  }

  async function save() {
    if (!dirty || saving || disabled) return;
    if (!draft.name.trim()) {
      setError("상호를 입력해 주세요.");
      editor?.inputs.get("name")?.focus();
      return;
    }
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
      setNotice("사업자 정보를 저장했습니다.");
      onSaved?.(result.recipient, result.updatedAt);
      onBlockingChange?.(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "사업자 정보를 저장하지 못했습니다.");
    } finally {
      setSaving(false);
    }
  }

  return <>
    <iframe className={styles.receiptDocumentFrame} ref={frameRef} srcDoc={editorHtml} onLoad={attachEditor}
      title="거래명세서 내용과 공급받는자 입력란" sandbox="allow-same-origin" referrerPolicy="no-referrer" />
    {editor ? createPortal(
      <div className="recipient-actions">
        <button type="button" onClick={() => void save()} disabled={disabled || saving || !dirty}>
          {saving ? "저장 중…" : "사업자 정보 저장"}
        </button>
        {dirty && <button type="button" disabled={disabled || saving} onClick={discardChanges}>변경 취소</button>}
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
      </div>,
      editor.actions,
    ) : null}
  </>;
}
