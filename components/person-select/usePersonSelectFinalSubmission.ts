"use client";

import { useCallback, useRef, useState } from "react";
import { personSelectJsonFetch } from "./usePersonSelectPublicData";

export function usePersonSelectFinalSubmission({
  slug, flushPending, onSubmitted,
}: {
  slug: string;
  flushPending: () => Promise<boolean>;
  onSubmitted: () => void;
}) {
  const inFlight = useRef(false);
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const confirmSubmit = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setSubmitError("");
    try {
      if (!(await flushPending())) throw new Error("보정 요청을 저장하지 못했어요. 다시 확인해 주세요.");
      await personSelectJsonFetch(`/api/pick/${slug}/submit`, {
        method: "POST",
        body: JSON.stringify({ confirmed: true }),
      });
      onSubmitted();
    } catch (cause) {
      setSubmitError(cause instanceof Error ? cause.message : "제출하지 못했어요.");
      inFlight.current = false;
      setSubmitting(false);
    }
  }, [flushPending, onSubmitted, slug]);

  return { submitError, submitting, confirmSubmit };
}
