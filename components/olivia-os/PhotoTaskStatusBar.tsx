"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, LoaderCircle, Square, TriangleAlert } from "lucide-react";
import { cancelRemotePhotoSortJob } from "@/lib/photo-classifier/remotePhotoSort";
import { useRemotePhotoJobStore } from "@/lib/store/useRemotePhotoJobStore";
import RemotePhotoProgressDetails from "@/components/photo-workspace/RemotePhotoProgressDetails";
import { ModalCloseButton } from "@/components/ui/ModalCloseButton";
import { PHOTO_TASK_JOBS_CHANGED, usePhotoTaskJobs, type PhotoTaskJob } from "./usePhotoTaskJobs";
import { StatusPanelButton } from "./StatusPanelButton";
import { useOliviaRuntimeStatus } from "./OliviaRuntimeStatusProvider";
import { useSharedPhotoWorkerStatus } from "@/lib/remote-jobs/useSharedPhotoWorkerStatus";
import { countActiveRemoteWork } from "@/lib/remote-jobs/photoTaskQueue";
import styles from "./OliviaDesktop.module.css";
import { DISMISSED_JOB_STORAGE_KEY, folderName, MAX_DISMISSED_JOB_IDS, operationLabel, persistDismissedJobIds, readDismissedJobIds, STAGE_LABEL } from "./photoTaskLabels";

/** 데스크톱 상태 패널과 별개의 실행 표시줄. 실패는 사용자가 닫을 때까지 남긴다. */
export function PhotoTaskStatusBar({ bridgeActive }: { bridgeActive: boolean }) {
  const { jobs, updateJob, cancelQueued } = usePhotoTaskJobs();
  const { data: runtimeStatus, refresh } = useOliviaRuntimeStatus();
  const { workers, state: workerStatus } = useSharedPhotoWorkerStatus();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [dismissedJobIds, setDismissedJobIds] = useState<string[]>(() => typeof window === "undefined" ? [] : readDismissedJobIds());
  const [cancelingQueued, setCancelingQueued] = useState(false);
  const [cancelError, setCancelError] = useState("");

  useEffect(() => {
    const syncDismissedJobs = (event: StorageEvent) => {
      if (event.key === DISMISSED_JOB_STORAGE_KEY) setDismissedJobIds(readDismissedJobIds());
    };
    window.addEventListener("storage", syncDismissedJobs);
    return () => window.removeEventListener("storage", syncDismissedJobs);
  }, []);

  useLayoutEffect(() => {
    if (!open || !menu.current || !popover.current) return;
    const details = menu.current;
    const panel = popover.current;
    const header = details.closest("header");
    if (!header) return;
    const toolbar = bridgeActive ? document.querySelector<HTMLElement>("[data-bridge-toolbar]") : null;
    const place = () => {
      const headerBottom = header.getBoundingClientRect().bottom;
      const toolbarBottom = toolbar?.getBoundingClientRect().bottom ?? headerBottom;
      const top = Math.max(headerBottom, toolbarBottom) + 6;
      panel.style.setProperty("--header-task-gap", `${top - headerBottom}px`);
      panel.style.setProperty("--header-task-height", `${Math.max(0, window.innerHeight - top - 12)}px`);
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !details.contains(event.target)) details.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      details.open = false;
      trigger.current?.focus({ preventScroll: true });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(header);
    if (toolbar) observer.observe(toolbar);
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [bridgeActive, open]);

  const visible = useMemo(
    () => jobs.filter((job) => !dismissedJobIds.includes(job.id)),
    [dismissedJobIds, jobs],
  );
  const onlineWorkers = new Set(workers.filter(({ online }) => online === true).map(({ workerId }) => workerId));
  const unavailable = visible.filter(({ status, target_worker }) => workerStatus === "connected"
    && status === "QUEUED" && target_worker && !onlineWorkers.has(target_worker));
  const unavailableIds = new Set(unavailable.map(({ id }) => id));
  const workCount = countActiveRemoteWork({ jobs, progress: runtimeStatus?.progress ?? [], dismissedIds: dismissedJobIds });
  const listedJobIds = useMemo(() => new Set(visible.map(({ id }) => id)), [visible]);
  const cancelUnavailable = async () => {
    setCancelingQueued(true);
    setCancelError("");
    try {
      await cancelQueued(unavailable.map(({ id }) => id));
      await refresh({ force: true });
    } catch (error) {
      setCancelError(error instanceof Error ? error.message : "대기 작업을 취소하지 못했습니다.");
    } finally {
      setCancelingQueued(false);
    }
  };

  function renderJob(job: PhotoTaskJob) {
    const failed = job.status === "FAILED";
    const done = job.status === "COMPLETED";
    const canceled = job.status === "CANCELED";
    const blocked = unavailableIds.has(job.id);
    const cancelRequested = Boolean(job.cancel_requested_at);
    const stage = blocked ? "대상 워커 연결 대기" : done ? "완료" : STAGE_LABEL[job.progress?.stage?.toUpperCase() ?? ""] || (job.status === "QUEUED" ? "대기 중" : "작업 중");
    const count = job.progress?.current !== undefined && job.progress?.total !== undefined
      ? `${job.progress.current.toLocaleString()} / ${job.progress.total.toLocaleString()}장`
      : null;
    const percent = job.progress?.current !== undefined && job.progress?.total && job.progress.total > 0
      ? Math.max(0, Math.min(100, Math.round((job.progress.current / job.progress.total) * 100)))
      : null;
    const sourceFolder = job.payload?.source_folder || job.payload?.source_relative_path || job.payload?.work_relative_path;
    const expanded = expandedJobId === job.id;
    const toggleDetail = () => setExpandedJobId((current) => current === job.id ? null : job.id);
    const cancel = async (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation();
      try {
        const updated = await cancelRemotePhotoSortJob(job.id);
        useRemotePhotoJobStore.getState().setTrackedJob(updated);
        updateJob(job.id, (item) => ({ ...item, status: updated.status, message: updated.message, error: updated.error, cancel_requested_at: updated.cancelRequested ? new Date().toISOString() : null }));
      } catch (error) {
        updateJob(job.id, (item) => ({ ...item, error: error instanceof Error ? error.message : "취소 요청을 보내지 못했습니다." }));
      }
    };
    return (
      <div key={job.id} className={styles.photoTaskStatusItem}>
        <div className={styles.photoTaskStatusRow} data-state={failed || blocked ? "failed" : canceled ? "cancelled" : done ? "done" : "running"} onClick={toggleDetail} role="button" tabIndex={0} aria-expanded={expanded} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") toggleDetail(); }}>
          {failed || blocked ? <TriangleAlert size={15} /> : canceled || done ? <Check size={15} /> : <LoaderCircle size={15} className={styles.photoTaskStatusSpin} />}
          <span><strong className={styles.photoTaskLine}><span title={sourceFolder}>{operationLabel(job)} · {folderName(job)}</span>{count ? <b>{count}</b> : null}</strong><small>{failed ? (job.error || job.message || "작업에 실패했습니다.") : canceled ? (job.message || "작업을 취소했습니다. NAS 원본은 변경되지 않았습니다.") : stage}</small>{percent !== null ? <i className={styles.photoTaskGauge}><i style={{ width: `${percent}%` }} /></i> : null}</span>
          {!failed && !done && !canceled && !cancelRequested ? <button type="button" className={styles.photoTaskCancel} onClick={(event) => void cancel(event)}><Square size={10} fill="currentColor" /> 취소</button> : cancelRequested && !canceled ? <em className={styles.photoTaskCancelPending}>취소 요청됨</em> : null}
          <ModalCloseButton
            className={styles.photoTaskClose}
            onClick={(event) => {
              event.stopPropagation();
              setDismissedJobIds((current) => {
                const next = current.includes(job.id) ? current : [...current, job.id].slice(-MAX_DISMISSED_JOB_IDS);
                persistDismissedJobIds(next);
                return next;
              });
              setExpandedJobId((current) => current === job.id ? null : current);
            }}
          />
        </div>
        {expanded ? <div className={styles.photoTaskStatusDetail}><RemotePhotoProgressDetails job={{ status: job.status, progress: job.progress ?? null, message: job.message, error: job.error, cancelRequested }} sourceFolder={sourceFolder} /></div> : null}
      </div>
    );
  }

  return (
    <details ref={menu} className={styles.headerTaskMenu} onToggle={(event) => {
      setOpen(event.currentTarget.open);
      if (event.currentTarget.open) window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
    }}>
      <summary ref={trigger} aria-controls={popoverId}>작업 <ChevronDown size={13} aria-hidden="true" />
        {workCount > 0 ? <b className={styles.headerTaskBadge} aria-label={`진행 중이거나 실패한 작업 ${workCount}건`}>{workCount}</b> : null}
      </summary>
      <div ref={popover} id={popoverId} className={styles.headerTaskPopover} role="region" aria-label="작업 진행 상태">
        <StatusPanelButton listedJobIds={listedJobIds} />
        {workCount === 0 && !visible.length ? <p>지금 돌아가거나 실패한 작업이 없습니다.</p> : null}
        {visible.length ? <div className={styles.headerTaskJobs}>
          {visible.filter(({ id }) => !unavailableIds.has(id)).map(renderJob)}
          {unavailable.length ? <section aria-label="실행 못 함" className={styles.blockedPhotoTasks}>
            <header><strong>실행 못 함 {unavailable.length}건</strong>
              <button type="button" className={styles.photoTaskCancel} disabled={cancelingQueued}
                onClick={() => void cancelUnavailable()}>일괄 취소</button>
            </header>
            {unavailable.map(renderJob)}
          </section> : null}
          {cancelError ? <p role="alert">{cancelError}</p> : null}
        </div> : null}
      </div>
    </details>
  );
}
