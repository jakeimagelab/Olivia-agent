"use client";

import { useState } from "react";
import { Link2 } from "lucide-react";
import type { UnlinkedProjectDocument } from "@/lib/clients/documentLinking";

export default function UnlinkedDocumentList({ documents, clientId, workflowRunId, onLinked, rowClass }: {
  documents?: UnlinkedProjectDocument[];
  clientId: string;
  workflowRunId?: string;
  onLinked: () => void;
  rowClass: string;
}) {
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  if (!documents?.length) return null;

  async function link(document: UnlinkedProjectDocument) {
    setPending(document.id);
    setError("");
    try {
      const response = await fetch("/api/clients/" + encodeURIComponent(clientId) + "/workspace/link-document", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentId: document.id, table: document.table, workflowRunId }),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "문서를 연결하지 못했습니다.");
      onLinked();
    } catch (error) {
      setError(error instanceof Error ? error.message : "문서를 연결하지 못했습니다.");
    } finally {
      setPending("");
    }
  }

  return <div aria-label="연결 안 된 문서">
    {documents.map((document) => <div className={rowClass} key={document.table + ":" + document.id}>
      <Link2 size={15} aria-hidden="true" />
      <span><strong>{document.label}</strong><small>{document.title} · 연결 안 된 문서 {documents.length}건</small></span>
      <button type="button" disabled={Boolean(pending)} onClick={() => void link(document)}>
        {pending === document.id ? "연결 중…" : "이 고객에 연결"}
      </button>
    </div>)}
    {error ? <p role="alert">{error}</p> : null}
  </div>;
}
