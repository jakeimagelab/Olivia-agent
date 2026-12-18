"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { personSelectFeedbackPath, personSelectProgress } from "./personSelectProgress";
import { personSelectNeedMessage, type PersonSelectMeData } from "./personSelectPublicModel";
import type { usePersonChoiceSync } from "./usePersonChoiceSync";

export function usePersonSelectHandoff({ slug, me, categoryKey, sync, onNextCategory }: {
  slug: string;
  me: PersonSelectMeData | null;
  categoryKey: string;
  sync: ReturnType<typeof usePersonChoiceSync>;
  onNextCategory?: (key: string) => void;
}) {
  const router = useRouter();
  const [step, setStep] = useState<"picking" | "saving" | "saved">("picking");
  const [error, setError] = useState("");
  const inProgress = useRef(false);
  const count = sync.displayedChoices.length;
  const progress = me && personSelectProgress(me, categoryKey, count);
  const canFinish = Boolean(progress?.canContinue && !me?.event.locked && !me?.person.submitted_at);
  const next = progress?.missing?.key;
  const { flushNow, getPendingDiffs } = sync;
  const finish = useCallback(async () => {
    if (!canFinish || inProgress.current) return;
    inProgress.current = true;
    setError("");
    setStep("saving");
    if (await flushNow()) {
      setStep("saved");
    } else {
      inProgress.current = false;
      setError("선택을 저장하지 못했어요. 다시 시도해 주세요.");
      setStep("picking");
    }
  }, [canFinish, flushNow]);

  // Only a new local pick can trigger navigation. Opening saved selections for edits must stay here.
  const previousCount = useRef(count);
  useEffect(() => {
    const increased = count > previousCount.current;
    previousCount.current = count;
    if (increased && progress?.autoAdvance && getPendingDiffs().some((diff) => diff.selected)) {
      void finish();
    }
  }, [count, finish, progress?.autoAdvance, getPendingDiffs]);

  useEffect(() => {
    if (step !== "saved") return;
    if (!canFinish || sync.pendingCount) {
      inProgress.current = false;
      setStep("picking");
      return;
    }
    if (!next) router.push(personSelectFeedbackPath(slug, categoryKey));
    else if (onNextCategory) onNextCategory(next);
    else router.push(`/pick/${slug}/c/${encodeURIComponent(next)}`);
  }, [canFinish, categoryKey, next, onNextCategory, router, slug, step, sync.pendingCount]);

  return {
    canFinish, busy: step !== "picking", error, finish,
    nextLabel: progress?.canContinue && next ? "다음 항목" : "선택 완료",
    note: me?.event.locked ? "선택이 마감됐어요."
      : progress?.missing?.key === categoryKey && count > 0 && count < progress.missing.need
        ? `${progress.missing.need - count}장 더 골라주세요.`
        : progress?.missing ? personSelectNeedMessage(progress.missing) : "",
  };
}
