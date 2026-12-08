"use client";

import { createContext, useContext, useEffect } from "react";
import { useBackgroundJobsStore } from "@/lib/store/useBackgroundJobsStore";

type Target = { id: string; returnPath: string };
export const PhotoToolProgressTarget = createContext<Target | null>(null);

export function usePhotoToolProgress(label: string, running: boolean, current: number, total: number, message?: string, targetOverride?: Target) {
  const windowTarget = useContext(PhotoToolProgressTarget);
  const target = targetOverride ?? windowTarget;
  const id = target?.id;
  const returnPath = target?.returnPath;

  useEffect(() => {
    if (!id || !returnPath) return;
    const store = useBackgroundJobsStore.getState();
    const previous = store.jobs[id];
    if (!running) {
      if (previous) store.dismissJob(id);
      return;
    }
    if (!previous) {
      store.startJob({ id, label, cur: current, total, msg: message, status: "running", returnPath, cancelable: false, cancelRef: { current: false } });
    } else if (previous.cur !== current || previous.total !== total || previous.msg !== message) {
      store.updateJob(id, { cur: current, total, msg: message });
    }
  }, [current, id, label, message, returnPath, running, total]);

  useEffect(() => () => {
    if (id && useBackgroundJobsStore.getState().jobs[id]) useBackgroundJobsStore.getState().dismissJob(id);
  }, [id]);
}
