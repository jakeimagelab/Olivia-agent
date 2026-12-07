"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Modal from "@/components/ui/Modal";
import type { DocumentClientCandidate } from "@/lib/clients/documentLinking";
import styles from "./DocumentClientChoice.module.css";

type RequestState = { hospitalName: string; candidates: DocumentClientCandidate[] };
type RequestBody = Record<string, any>;

export class DocumentChoiceCancelled extends Error {}

export function useDocumentClientChoice() {
  const [choice, setChoice] = useState<RequestState | null>(null);
  const pending = useRef<((selection: string | null) => void) | null>(null);
  const finish = useCallback((selection: string | null) => {
    pending.current?.(selection);
    pending.current = null;
    setChoice(null);
  }, []);
  useEffect(() => () => { pending.current?.(null); pending.current = null; }, []);

  const requestDocumentSave = useCallback(async (
    url: string,
    hospitalName: string,
    request: (clientId?: string) => RequestInit,
  ) => {
    const attempt = async (clientId?: string) => {
      const response = await fetch(url, request(clientId));
      const data: RequestBody = await response.json().catch(() => ({}));
      return { response, data };
    };
    const first = await attempt();
    if (first.response.status !== 409 || first.data.requiresClientChoice !== true) return first;
    const clientId = await new Promise<string | null>((resolve) => {
      pending.current?.(null);
      pending.current = resolve;
      setChoice({ hospitalName, candidates: Array.isArray(first.data.candidates) ? first.data.candidates : [] });
    });
    if (!clientId) throw new DocumentChoiceCancelled();
    return attempt(clientId);
  }, []);
  return {
    requestDocumentSave,
    customerChoice: choice ? <DocumentClientChoice {...choice} onFinish={finish} /> : null,
  };
}

function DocumentClientChoice({ hospitalName, candidates, onFinish }: RequestState & { onFinish: (id: string | null) => void }) {
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<DocumentClientCandidate[]>([]);
  const [registering, setRegistering] = useState(false);
  const [name, setName] = useState(hospitalName === "병원명 없음" ? "" : hospitalName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const registrationRef = useRef<string>(null);

  useEffect(() => {
    const term = query.trim();
    if (!term) return;
    const abort = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch("/api/clients?q=" + encodeURIComponent(term), { signal: abort.signal, cache: "no-store" });
        const body = await response.json();
        if (!response.ok || !body.ok) throw new Error("고객 목록을 불러오지 못했습니다.");
        setResults((body.clients ?? []).slice(0, 20));
      } catch {
        if (!abort.signal.aborted) setError("고객 목록을 불러오지 못했습니다.");
      }
    }, 250);
    return () => { abort.abort(); window.clearTimeout(timer); };
  }, [query]);

  async function register() {
    setBusy(true);
    setError("");
    registrationRef.current ??= crypto.randomUUID();
    try {
      const response = await fetch("/api/clients", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ hospital_name: name.trim(), documentRegistrationId: registrationRef.current }),
      });
      const body = await response.json();
      if (!response.ok || !body.ok || !body.id) throw new Error(body.error || "새 고객을 등록하지 못했습니다.");
      onFinish(body.id);
    } catch (error) {
      setError(error instanceof Error ? error.message : "새 고객을 등록하지 못했습니다.");
      setBusy(false);
    }
  }

  const shown = query.trim() ? results : candidates;
  return <Modal open title="어느 고객의 문서인가요?" onClose={() => { if (!busy) onFinish(null); }}>
    <form className={styles.form} onSubmit={(event) => {
      event.preventDefault();
      if (busy) return;
      if (registering && name.trim()) void register();
      else if (selected && shown.some(({ id }) => id === selected)) onFinish(selected);
    }}>
      {registering ? <label className={styles.field}>병원명<input autoFocus value={name} maxLength={160} onChange={(event) => setName(event.target.value)} /></label>
        : <>
          <label className={styles.field}>기존 고객 검색<input autoFocus value={query} onChange={(event) => {
            setQuery(event.target.value); setResults([]); setSelected(""); setError("");
          }} /></label>
          {shown.length ? <fieldset className={styles.candidates} aria-label="연결할 고객">
            {shown.map((client) => <label key={client.id}>
              <input name="document-client" type="radio" value={client.id} checked={selected === client.id} onChange={() => setSelected(client.id)} />
              <span><strong>{client.hospital_name}</strong>{client.contact_name || client.phone ? <small>{[client.contact_name, client.phone].filter(Boolean).join(" · ")}</small> : null}</span>
            </label>)}
          </fieldset> : <p>{query.trim() ? "검색된 고객을 선택하거나 새 고객을 등록해 주세요." : "저장할 고객을 검색하거나 새로 등록해 주세요."}</p>}
        </>}
      {error ? <p role="alert">{error}</p> : null}
      <div className={styles.actions}>
        <button type="button" onClick={() => { setRegistering((value) => !value); setError(""); }} disabled={busy}>
          {registering ? "기존 고객 선택" : "새 고객 등록"}
        </button>
        <button type="submit" className={styles.primary} disabled={busy || (registering ? !name.trim() : !selected)}>
          {busy ? "등록 중…" : registering ? "등록하고 저장" : "연결하고 저장"}
        </button>
      </div>
    </form>
  </Modal>;
}
