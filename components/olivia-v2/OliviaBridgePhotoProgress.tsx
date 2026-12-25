"use client";

import { useEffect, useRef, useState } from "react";
import { bridgeChatProjectId, readFinishedBridgeChatJob, reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import type { BridgeChatJob } from "@/lib/photo-bridge/chatPhotoTask";
import { useBackgroundJobsStore } from "@/lib/store/useBackgroundJobsStore";
import { useOliviaDesktopStore } from "@/lib/store/useOliviaDesktopStore";
import { bridgePhotoToolHref, bridgePhotoToolWindowId } from "@/lib/photo-bridge/photoToolLink";
import { bridgeProjectProgress, bridgeRemoteProgress, type BridgeJobProgress } from "@/lib/photo-bridge/chatPhotoProgress";
import { cancelPhotoJob } from "@/lib/remote-jobs/cancelPhotoJob";
import { savePhotoJobResult } from "@/lib/photo-bridge/savePhotoJobResult";

export function OliviaBridgePhotoProgress({ job, canContinue, onContinue, card = false }: {
  job: BridgeChatJob;
  canContinue: boolean;
  onContinue: (message: string) => void;
  /** 모바일: 작업명·장수·진행 막대·[취소]가 있는 카드로 보여준다. */
  card?: boolean;
}) {
  const local = useBackgroundJobsStore((state) => job.kind === "local" ? state.jobs[job.id] : undefined);
  const initialMessage = job.kind === "local" ? "작업 창에서 준비 중" : "작업 대기 중";
  const [remote, setRemote] = useState<BridgeJobProgress>(() => (job.kind === "local" ? readFinishedBridgeChatJob(job.id) : undefined)
    ?? { state: "running", text: initialMessage, total: job.count });
  const toolWindowId = job.task === "classification-review" ? "olivia-bridge" : bridgePhotoToolWindowId(bridgePhotoToolHref(job.task));
  const toolOpen = useOliviaDesktopStore((state) => Boolean(toolWindowId && state.windows[toolWindowId]));
  const continued = useRef(false);
  const [canceling, setCanceling] = useState(false);
  const [cancelError, setCancelError] = useState("");
  const cancel = async () => {
    setCanceling(true);
    setCancelError("");
    try { await cancelPhotoJob(job.kind === "project" ? { projectId: job.id } : { jobId: job.id }); }
    catch (error) {
      setCanceling(false);
      setCancelError(error instanceof Error ? error.message : "취소하지 못했어요. 다시 눌러 주세요.");
    }
  };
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
        const next = job.kind === "remote" && detail.job ? bridgeRemoteProgress(job, detail.job) : detail.project ? bridgeProjectProgress(job, detail.project) : undefined;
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

  // Mac Studio 작업의 결과는 서버가 남긴다. 이 브라우저에서 돌린 작업만 여기서 보고한다.
  useEffect(() => {
    if (job.kind !== "local" || progress.state === "running") return;
    void savePhotoJobResult({ jobId: job.id, label: job.label, state: progress.state, text: progress.text });
  }, [job.id, job.kind, job.label, progress.state, progress.text]);

  useEffect(() => {
    if (progress.state !== "done" || !canContinue || continued.current || !job.next) return;
    const key = `olivia:bridge-next:${job.next}`;
    if (sessionStorage.getItem(key)) return;
    continued.current = true;
    sessionStorage.setItem(key, "1");
    onContinue(job.next);
  }, [canContinue, job.next, onContinue, progress.state]);

  // 작업 창이 닫혀 있고 돌고 있는 작업도 없으면 준비 중이라고 말하지 않는다.
  if (job.kind === "local" && !local && !bridgeProjectId && progress.state === "running" && !toolOpen) return null;

  if (card) {
    const running = progress.state === "running";
    const counted = Boolean(progress.total) && typeof progress.current === "number";
    return <div className="olivia-job-card" data-state={progress.state} role="status">
      <strong>{job.label}</strong>
      <span>{running && counted ? `${progress.current!.toLocaleString("ko-KR")} / ${progress.total!.toLocaleString("ko-KR")}장` : progress.text}</span>
      {running ? <progress aria-label={`${job.label} 진행률`} {...(counted ? { value: progress.current, max: progress.total } : {})} /> : null}
      {running && job.kind !== "local" ? <button type="button" disabled={canceling} onClick={() => void cancel()}>{canceling ? "취소 요청함" : "취소"}</button> : null}
      {cancelError ? <span role="alert" data-error="">{cancelError}</span> : null}
    </div>;
  }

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
