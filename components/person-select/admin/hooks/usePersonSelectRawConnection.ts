"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readApiResponse } from "@/lib/http/apiResponse";
import { loadRemoteWorkerStatus } from "@/lib/remote-jobs/workerStatusClient";

type WorkerStatus = { worker?: { online?: boolean | null }; stale?: boolean };
type SourceResult = { source_relative_path: string; verifiedCount: number };

export function usePersonSelectRawConnection({
  eventId, path, onLinked,
}: {
  eventId: string;
  path: string | null;
  onLinked: (path: string) => void;
}) {
  const [workerOnline, setWorkerOnline] = useState<boolean | null>(null);
  const [picker, setPicker] = useState<{ previousPath: string | null } | null>(null);
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState("");
  const [verified, setVerified] = useState<SourceResult | null>(null);
  const statusRequest = useRef(0);
  const linkingRequest = useRef(false);

  const checkWorker = useCallback(async (fresh = true) => {
    const request = ++statusRequest.current;
    setWorkerOnline(null);
    try {
      const status = fresh
        ? await readApiResponse<WorkerStatus>(await fetch("/api/remote-workers/status", {
          cache: "no-store", signal: AbortSignal.timeout(12_000),
        }), "Mac Studio")
        : await loadRemoteWorkerStatus<WorkerStatus>();
      if (statusRequest.current === request) setWorkerOnline(!status.stale && status.worker?.online === true);
    } catch {
      if (statusRequest.current === request) setWorkerOnline(false);
    }
  }, []);

  useEffect(() => {
    void checkWorker(false);
    return () => { statusRequest.current += 1; };
  }, [checkWorker]);

  async function connect(selectedPath: string) {
    if (!picker || linkingRequest.current) return;
    linkingRequest.current = true;
    setPicker(null);
    setError("");
    setLinking(true);
    setVerified(null);
    try {
      const response = await fetch(`/api/person-select/${eventId}/raw-source`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source_relative_path: selectedPath,
          previous_source_relative_path: picker.previousPath,
        }),
      });
      const result = await readApiResponse<SourceResult>(response, "JPG 폴더 연결");
      if (!result.source_relative_path) throw new Error("연결한 JPG 폴더를 확인하지 못했습니다.");
      onLinked(result.source_relative_path);
      setVerified(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "JPG 폴더를 연결하지 못했습니다.");
      void checkWorker();
    } finally {
      linkingRequest.current = false;
      setLinking(false);
    }
  }

  return {
    workerOnline,
    checkWorker,
    picker,
    openPicker: () => setPicker({ previousPath: path }),
    closePicker: () => setPicker(null),
    connect,
    linking,
    error,
    clearError: () => setError(""),
    verifiedCount: verified?.source_relative_path === path ? verified.verifiedCount : null,
  };
}
