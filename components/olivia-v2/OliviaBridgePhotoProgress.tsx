"use client";

import { useEffect, useRef, useState } from "react";
import { bridgeChatProjectId, readFinishedBridgeChatJob, reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import type { BridgeChatJob } from "@/lib/photo-bridge/chatPhotoTask";
import { useBackgroundJobsStore } from "@/lib/store/useBackgroundJobsStore";
import { useOliviaDesktopStore } from "@/lib/store/useOliviaDesktopStore";
import { bridgePhotoToolHref, bridgePhotoToolWindowId } from "@/lib/photo-bridge/photoToolLink";
import type { BridgeRawCopyResult } from "@/lib/selectMatch/bridgeRawCopyTypes";
import type { RemoteJobProgress } from "@/lib/remote-jobs/progress";

type Progress = { state: "running" | "done" | "error" | "cancelled"; text: string; current?: number; total?: number };

type RemoteProgress = {
  status: string;
  progress?: RemoteJobProgress;
  result?: Partial<BridgeRawCopyResult> & { jpgCount?: number; sceneCount?: number };
  message?: string;
  error?: string;
};

function jobProgress(job: BridgeChatJob, detail: RemoteProgress): Progress {
  const { status, result, progress } = detail;
  const total = progress?.total ?? job.count;
  if (status === "CANCELED") return { state: "cancelled", text: detail.message || "작업을 취소했습니다." };
  if (status === "FAILED") return { state: "error", text: detail.error || detail.message || "사진 작업이 실패했습니다." };
  if (status === "COMPLETED") {
    if (job.task === "raw-match" && typeof result?.copied === "number") {
      return { state: result.failed ? "error" : "done", text: `선택 ${result.selected}장 · 복사 완료 ${result.copied}장 · RAW 못 찾음 ${result.missing}장 · 중복 ${result.duplicates}장 · 이미 있음 ${result.alreadyCopied}장${result.failed ? ` · 오류 ${result.failed}장` : ""}` };
    }
    if (job.task === "classification" && typeof result?.sceneCount === "number") {
      return { state: "done", text: `사진 ${result.jpgCount ?? total ?? 0}장 · ${result.sceneCount}개 장면 분류 완료` };
    }
    return { state: "done", text: `${job.label} 완료` };
  }
  return { state: "running", text: progress?.message ?? detail.message ?? (status === "QUEUED" ? "작업 대기 중" : "진행 중"), current: progress?.current ?? 0, total };
}

type ProjectProgress = {
  status: string;
  jpg_count?: number;
  merged_jpg_count?: number;
  classified_jpg_count?: number;
  scene_count?: number;
  merge_error?: string;
  copy_error?: string;
  classification_error?: string;
  job?: RemoteProgress;
};

function projectProgress(job: BridgeChatJob, project: ProjectProgress): Progress {
  const { status } = project;
  if (job.task === "jpg-prep" && /^(?:MERGE_COMPLETED|CLASSIFY_|COPY_)/u.test(status)) {
    return { state: "done", text: `JPG ${project.merged_jpg_count ?? project.jpg_count ?? 0}장 정리 완료` };
  }
  if (status === "CLASSIFY_COMPLETED") return { state: "done", text: `사진 ${project.classified_jpg_count ?? project.jpg_count ?? 0}장 · ${project.scene_count ?? 0}개 장면 분류 완료` };
  if (/FAILED|ERROR|REVIEW_REQUIRED/u.test(status)) {
    return { state: "error", text: project.classification_error || project.copy_error || project.merge_error || "작업 상태를 확인해 주세요." };
  }
  if (project.job && ["RUNNING", "QUEUED"].includes(project.job.status)) return jobProgress(job, project.job);
  return { state: "running", text: status === "MERGING" ? "JPG 정리 중" : status === "CLASSIFYING" ? "사진 분류 중" : "작업 대기 중", total: job.count };
}

export function OliviaBridgePhotoProgress({ job, canContinue, onContinue }: {
  job: BridgeChatJob;
  canContinue: boolean;
  onContinue: (message: string) => void;
}) {
  const local = useBackgroundJobsStore((state) => job.kind === "local" ? state.jobs[job.id] : undefined);
  const initialMessage = job.kind === "local" ? "작업 창에서 준비 중" : "작업 대기 중";
  const [remote, setRemote] = useState<Progress>(() => (job.kind === "local" ? readFinishedBridgeChatJob(job.id) : undefined)
    ?? { state: "running", text: initialMessage, total: job.count });
  const continued = useRef(false);
  const bridgeProjectId = remote.state === "running" && job.kind === "local" ? local?.bridgeProjectId ?? bridgeChatProjectId(job.id) : undefined;
  const progress = local && !bridgeProjectId ? { state: local.status, text: local.msg ?? local.label, current: local.cur, total: local.total } : remote;

  useEffect(() => {
    const trackedId = bridgeProjectId ?? (job.kind === "local" ? undefined : job.id);
    if (!trackedId) return;
    const controller = new AbortController();
    const endpoint = job.kind === "remote" ? "/api/remote-jobs?id=" : "/api/photo-storage/projects?projectId=";
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch(endpoint + encodeURIComponent(trackedId), { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error("작업 상태를 읽지 못했습니다.");
        const detail = await response.json();
        if (controller.signal.aborted) return;
        const next = job.kind === "remote" && detail.job ? jobProgress(job, detail.job) : detail.project ? projectProgress(job, detail.project) : undefined;
        if (next) {
          setRemote(next);
          if (next.state !== "running") {
            if (bridgeProjectId) reportBridgeChatJob(job, next.state, next.text, next.current, next.total);
            return;
          }
        }
      } catch {
        if (controller.signal.aborted) return;
        setRemote((current) => ({ ...current, text: "작업 상태를 다시 확인하고 있습니다." }));
      }
      timer = setTimeout(poll, 2_500);
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [bridgeProjectId, job]);

  useEffect(() => {
    if (progress.state !== "done" || !canContinue || continued.current || !job.next) return;
    const key = `olivia:bridge-next:${job.next}`;
    if (sessionStorage.getItem(key)) return;
    continued.current = true;
    sessionStorage.setItem(key, "1");
    onContinue(job.next);
  }, [canContinue, job.next, onContinue, progress.state]);

  return <div className={`olivia-progress-timeline__step is-${progress.state === "running" ? "active" : progress.state}`} role="status">
    <span>{progress.text}</span>
    {job.task === "raw-match" && progress.state === "error" ? <a href={bridgePhotoToolHref("raw-match")} onClick={(event) => {
      const desktop = useOliviaDesktopStore.getState();
      const id = bridgePhotoToolWindowId(bridgePhotoToolHref("raw-match"));
      if (id && desktop.windows[id]) {
        event.preventDefault();
        desktop.focusWindow(id);
      }
    }}>RAW 매칭 창에서 확인</a> : null}
    {progress.state === "running" && Boolean(progress.total) && typeof progress.current === "number" ? <>
      <progress value={progress.current} max={progress.total} aria-label={`${job.label} 진행률`} />
      <small>{progress.current.toLocaleString("ko-KR")} / {progress.total?.toLocaleString("ko-KR")}장</small>
    </> : null}
  </div>;
}
