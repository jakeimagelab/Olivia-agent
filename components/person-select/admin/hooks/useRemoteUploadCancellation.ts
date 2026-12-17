"use client";

import { useCallback, useRef, useState } from "react";

import { ApiResponseError, readApiResponse } from "@/lib/http/apiResponse";

export function useRemoteUploadCancellation(jobId: string, setMessage: (message: string) => void) {
  const requestRef = useRef("");
  const [pending, setPending] = useState<{ jobId: string; state: "requesting" | "requested" } | null>(null);

  const cancel = useCallback(async () => {
    if (!jobId || requestRef.current === jobId) return;
    requestRef.current = jobId;
    setPending({ jobId, state: "requesting" });
    setMessage("");
    try {
      const response = await fetch(`/api/remote-jobs?id=${encodeURIComponent(jobId)}`, { method: "DELETE" });
      await readApiResponse(response, "업로드 취소");
      if (requestRef.current === jobId) setPending({ jobId, state: "requested" });
    } catch (cause) {
      // If the job finished before DELETE arrived, the existing poll will show its actual result.
      if (cause instanceof ApiResponseError && cause.status === 409) return;
      if (requestRef.current === jobId) {
        requestRef.current = "";
        setPending(null);
        setMessage(cause instanceof Error ? cause.message : "업로드를 취소하지 못했습니다.");
      }
    }
  }, [jobId, setMessage]);

  return {
    cancel,
    cancelState: pending?.jobId === jobId ? pending.state : null,
  };
}
