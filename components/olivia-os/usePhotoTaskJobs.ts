"use client";

import { useCallback, useEffect, useState } from "react";
import type { RemoteJobProgress } from "@/lib/remote-jobs/progress";
import { isInternalRemoteJob } from "@/lib/remote-jobs/internalActions";
import { PHOTO_TASK_ACTIONS, photoTaskNeedsAttention } from "@/lib/remote-jobs/photoTaskQueue";
import type { BridgeFileAction } from "@/lib/photo-bridge/fileActions";

export const PHOTO_TASK_JOBS_CHANGED = "olivia:photo-task-jobs-changed";

export type PhotoTaskJob = {
  id: string;
  action: string;
  target_worker?: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED" | string;
  payload?: {
    action?: BridgeFileAction;
    source?: string;
    mode?: string;
    source_relative_path?: string;
    source_folder?: string;
    work_relative_path?: string;
    jpgRoot?: { folderName?: string };
    only?: "all" | "연출" | "프로필" | "인테리어";
  } | null;
  progress?: RemoteJobProgress | null;
  message?: string | null;
  error?: string | null;
  cancel_requested_at?: string | null;
  completed_at?: string | null;
};

const COMPLETED_VISIBILITY_MS = 8_000;

export function filterVisiblePhotoTaskJobs(jobs: readonly PhotoTaskJob[], now = Date.now()) {
  return jobs.filter((job) => {
    if (!PHOTO_TASK_ACTIONS.includes(job.action) || isInternalRemoteJob(job)) return false;
    if (photoTaskNeedsAttention(job.status) || job.status === "CANCELED") return true;
    return job.status === "COMPLETED" && job.completed_at
      ? now - new Date(job.completed_at).getTime() < COMPLETED_VISIBILITY_MS
      : false;
  });
}

/** 원격 사진 작업의 실시간 조회와 재조회 주기를 한곳에서 관리한다. */
export function usePhotoTaskJobs() {
  const [jobs, setJobs] = useState<PhotoTaskJob[]>([]);

  useEffect(() => {
    let mounted = true;
    let timer: number | null = null;
    let reading = false;
    let rerunWhenReady = false;
    let visibleCount = 0;

    const nextDelay = () => document.visibilityState === "hidden" ? 60_000 : visibleCount === 0 ? 30_000 : 5_000;
    const schedule = () => {
      if (!mounted) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => void read(), nextDelay());
    };

    const read = async () => {
      if (reading) {
        rerunWhenReady = true;
        return;
      }
      reading = true;
      try {
        const response = await fetch("/api/remote-jobs?view=photo-tasks", { cache: "no-store" });
        const body = await response.json();
        if (!mounted || !response.ok || !body?.ok) return;
        const nextJobs = filterVisiblePhotoTaskJobs((body.jobs as PhotoTaskJob[] | undefined) ?? []);
        visibleCount = nextJobs.some(({ status }) => status === "QUEUED" || status === "RUNNING") ? 1 : 0;
        setJobs(nextJobs);
      } catch {
        // 상태 표시는 본문을 막으면 안 된다. 다음 주기에 다시 확인한다.
      } finally {
        reading = false;
        if (rerunWhenReady) {
          rerunWhenReady = false;
          void read();
        } else {
          schedule();
        }
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") {
        schedule();
        return;
      }
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      void read();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener(PHOTO_TASK_JOBS_CHANGED, onVisibilityChange);
    void read();
    return () => {
      mounted = false;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener(PHOTO_TASK_JOBS_CHANGED, onVisibilityChange);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  const updateJob = useCallback((jobId: string, update: (job: PhotoTaskJob) => PhotoTaskJob) => {
    setJobs((current) => current.map((job) => job.id === jobId ? update(job) : job));
  }, []);

  const cancelQueued = useCallback(async (ids: string[]) => {
    const response = await fetch("/api/remote-jobs?queued=1", {
      method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok || !Array.isArray(body.canceledIds)) {
      throw new Error(body?.error ?? "대기 작업을 취소하지 못했습니다.");
    }
    const canceled = new Set<string>(body.canceledIds);
    setJobs((current) => current.map((job) => canceled.has(job.id)
      ? { ...job, status: "CANCELED", message: "사용자가 대기 중인 작업을 취소했습니다." } : job));
    window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
  }, []);

  return { jobs, updateJob, cancelQueued };
}
