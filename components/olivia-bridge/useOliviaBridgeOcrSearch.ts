"use client";

import { useEffect, useRef, useState } from "react";
import type { BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import { normalizeBridgeOcrText, searchBridgePhotoText, type BridgeOcrProgress } from "@/lib/photo-bridge/bridgeOcr";

type SearchResult = BridgeOcrProgress & {
  scopeKey: string;
  query: string;
  status: "running" | "done" | "stopped" | "error";
  error?: string;
};

export function useOliviaBridgeOcrSearch({
  scopeKey, folderKey, photos,
}: {
  scopeKey: string | null;
  folderKey: string | null;
  photos: readonly BridgeJpgFile[];
}) {
  const [enabled, setEnabled] = useState(false);
  const [query, setQuery] = useState("");
  const [lastResult, setResult] = useState<SearchResult | null>(null);
  const pending = useRef<{ scopeKey: string; controller: AbortController } | null>(null);
  const index = useRef<{ folderKey: string; textById: Map<string, string> } | null>(null);
  const result = enabled && lastResult?.scopeKey === scopeKey ? lastResult : null;

  function abort() {
    const search = pending.current;
    pending.current = null;
    search?.controller.abort();
  }

  useEffect(() => () => {
    if (pending.current?.scopeKey === scopeKey) abort();
  }, [scopeKey]);

  function clear() {
    abort();
    setQuery("");
    setResult(null);
  }

  function toggle() {
    if (enabled) clear();
    setEnabled(!enabled);
  }

  function stop() {
    abort();
    setResult((current) => current?.status === "running" ? { ...current, status: "stopped" } : current);
  }

  async function search() {
    const term = query.trim();
    if (!scopeKey || !folderKey || !photos.length || !normalizeBridgeOcrText(term) || pending.current) return;
    const initial: SearchResult = { scopeKey, query: term, status: "running", processed: 0, failed: 0, total: photos.length, matches: new Set() };
    if (typeof Worker === "undefined" || typeof WebAssembly === "undefined" || typeof OffscreenCanvas === "undefined") {
      setResult({ ...initial, status: "error", error: "이 브라우저에서는 OCR을 사용할 수 없습니다. Chrome이나 Edge에서 다시 열어 주세요." });
      return;
    }

    const job = { scopeKey, controller: new AbortController() };
    pending.current = job;
    if (index.current?.folderKey !== folderKey) index.current = { folderKey, textById: new Map() };
    setResult(initial);
    try {
      const progress = await searchBridgePhotoText({
        photos,
        query: term,
        index: index.current.textById,
        signal: job.controller.signal,
        onProgress: (update) => {
          if (pending.current === job) setResult({ ...initial, ...update });
        },
      });
      if (pending.current === job) setResult({ ...initial, ...progress, status: "done" });
    } catch (error) {
      if (pending.current === job) setResult((current) => ({
        ...(current ?? initial),
        status: "error",
        error: error instanceof Error ? error.message : "OCR 검색에 실패했습니다. 다시 시도해 주세요.",
      }));
    } finally {
      if (pending.current === job) pending.current = null;
    }
  }

  return { enabled, toggle, query, setQuery, result, search, clear, stop };
}
