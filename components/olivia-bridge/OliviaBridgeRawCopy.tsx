"use client";

import { usePhotoToolProgress } from "@/components/photo-workspace/usePhotoToolProgress";
import { PhotoToolButton } from "@/components/photo-workspace/PhotoToolTheme";
import { useBridgeChatAutostart } from "@/components/photo-workspace/useBridgeChatAutostart";
import { reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import { Link2, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

import { PHOTO_TASK_JOBS_CHANGED } from "@/components/olivia-os/usePhotoTaskJobs";
import { usePhotoStudioExecution } from "@/components/photo-workspace/PhotoStudioExecutionContext";
import { BRIDGE_LOCAL_WORKER_ID } from "@/lib/photo-bridge/rawCopyPayload";
import { useSharedPhotoWorkerStatus } from "@/lib/remote-jobs/useSharedPhotoWorkerStatus";
import type { BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import { rawMatchProgressPercent } from "@/lib/photo-bridge/rawMatchDelivery";
import { mapWithConcurrency } from "@/lib/photo-classifier/browserProcessing";
import type { RemoteJobProgress } from "@/lib/remote-jobs/progress";
import { BRIDGE_RAW_COPY_ACTION, type BridgeRawCopyPayload, type BridgeRawCopyResult } from "@/lib/selectMatch/bridgeRawCopyTypes";
import { readJpgCaptureTime } from "@/lib/selectMatch/captureTimeReader";
import styles from "./OliviaBridgeWorkspace.module.css";

export type BridgeRawCopySource = {
  kind: "local" | "nas";
  folderName: string;
  path: string;
  displayPath: string;
};

export type BridgeRawCopyDraft = {
  source: BridgeRawCopySource;
  photos: readonly BridgeJpgFile[];
};

type Job = {
  id: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED";
  progress?: RemoteJobProgress | null;
  result?: BridgeRawCopyResult;
  error?: string | null;
  message?: string | null;
};

async function readJob(response: Response): Promise<Job> {
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok || typeof body.job?.id !== "string") {
    throw new Error(body?.error || "RAW 매칭 작업을 확인하지 못했습니다.");
  }
  return body.job as Job;
}

async function buildPayload({ source, photos }: BridgeRawCopyDraft): Promise<BridgeRawCopyPayload> {
  const selectedJpgs = await mapWithConcurrency([...photos], 6, async (photo) => {
    const file = source.kind === "local" ? photo.file ?? await photo.handle?.getFile() : undefined;
    if (source.kind === "local" && !file) throw new Error(`${photo.name}의 원본을 확인할 수 없습니다. Bridge에서 폴더를 다시 여세요.`);
    const capture = file ? await readJpgCaptureTime(file).catch(() => null) : null;
    return {
      name: photo.sourceName ?? photo.name,
      relativePath: photo.relativePath,
      size: file?.size ?? photo.size,
      captureTimeMs: capture?.timestampMs ?? null,
    };
  });
  return {
    sourceKind: source.kind,
    jpgRoot: { kind: "raw", projectKey: source.path || source.folderName, folderName: source.folderName, relativePath: source.path || undefined },
    selectedJpgs,
  };
}

const resultGroups = [
  { key: "missing", label: "RAW 못 찾음" },
  { key: "duplicate", label: "중복" },
  { key: "error", label: "오류" },
] as const;

export function OliviaBridgeRawCopy({ draft, onComplete, prepare, selectedCount, chat }: {
  draft: BridgeRawCopyDraft;
  onComplete: () => void;
  prepare?: () => Promise<BridgeRawCopyPayload>;
  selectedCount?: number;
  chat?: BridgeChatTaskHandoff;
}) {
  const { workerPresence } = usePhotoStudioExecution();
  const { workers } = useSharedPhotoWorkerStatus();
  const localOnline = workers.find((worker) => worker.workerId === BRIDGE_LOCAL_WORKER_ID)?.online;
  const [job, setJob] = useState<Job | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const local = draft.source.kind === "local";
  const activeJobId = job && (job.status === "QUEUED" || job.status === "RUNNING") ? job.id : undefined;
  const running = starting || Boolean(activeJobId);
  usePhotoToolProgress("RAW 매칭", !chat && starting, 0, selectedCount ?? draft.photos.length, "RAW 복사 준비 중");
  const result = job?.status === "COMPLETED" ? job.result : undefined;
  const canStart = !running && (local ? localOnline === true : workerPresence.online === true) && (Boolean(prepare) || draft.photos.length > 0);

  useEffect(() => {
    if (!activeJobId) return;
    const controller = new AbortController();
    let timeout: number | undefined;
    const poll = async () => {
      try {
        const next = await readJob(await fetch(`/api/remote-jobs?id=${encodeURIComponent(activeJobId)}`, {
          cache: "no-store", signal: controller.signal,
        }));
        if (controller.signal.aborted) return;
        setJob(next);
        setError("");
        if (next.status === "COMPLETED" && next.result && !next.result.failed && !next.result.missing && !next.result.duplicates) onComplete();
        if (next.status !== "RUNNING" && next.status !== "QUEUED") return;
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "RAW 매칭 작업 상태를 확인하고 있습니다.");
      }
      timeout = window.setTimeout(poll, 1500);
    };
    void poll();
    return () => { controller.abort(); window.clearTimeout(timeout); };
  }, [activeJobId, onComplete]);

  const start = async () => {
    if (!canStart) return;
    setStarting(true);
    reportBridgeChatJob(chat, "running", "RAW 복사를 준비하고 있습니다.");
    setJob(null);
    setError("");
    try {
      const payload = await (prepare ? prepare() : buildPayload(draft));
      const next = await readJob(await fetch("/api/remote-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: BRIDGE_RAW_COPY_ACTION, payload, ...(local ? { target_worker: BRIDGE_LOCAL_WORKER_ID } : {}) }),
      }));
      setJob(next);
      window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "RAW 매칭을 시작하지 못했습니다.";
      setError(message);
      reportBridgeChatJob(chat, "error", message);
    } finally {
      setStarting(false);
    }
  };

  useBridgeChatAutostart(chat, canStart, start);
  useEffect(() => {
    if (!chat || !job) return;
    if (job.status === "COMPLETED" && job.result) {
      const result = job.result;
      reportBridgeChatJob(chat, result.failed ? "error" : "done",
        `선택 ${result.selected}장 · 복사 완료 ${result.copied}장 · RAW 못 찾음 ${result.missing}장 · 중복 ${result.duplicates}장 · 이미 있음 ${result.alreadyCopied}장`,
        result.selected, result.selected);
    } else if (job.status === "FAILED" || job.status === "CANCELED") {
      reportBridgeChatJob(chat, job.status === "FAILED" ? "error" : "cancelled", job.error ?? job.message ?? "RAW 복사를 중단했습니다.");
    } else {
      reportBridgeChatJob(chat, "running", job.progress?.message ?? "RAW 복사 작업 대기 중", job.progress?.current ?? 0, job.progress?.total ?? selectedCount);
    }
  }, [chat, job, selectedCount]);

  const progress = job?.progress;
  const total = progress?.total ?? selectedCount ?? draft.photos.length;
  const current = progress?.current ?? 0;
  const selectionCount = (selectedCount ?? draft.photos.length).toLocaleString("ko-KR");

  return <section className={styles.rawCopyPanel}>
    <div className={styles.rawCopyCard}>
      <h3><Link2 size={17} aria-hidden="true" /> RAW 매칭 및 복사</h3>
      <p>{draft.source.displayPath} · 선택 {selectionCount}장</p>
      <p>JPG 상위 폴더에서 같은 파일명과 촬영시각의 RAW를 찾아 촬영 폴더의 Selected_RAW에 복사합니다.</p>
      <PhotoToolButton variant="primary"
        disabledReason={running ? "RAW 복사 작업을 처리하고 있습니다."
          : !prepare && !draft.photos.length ? "선택된 JPG가 없습니다."
          : (local ? localOnline : workerPresence.online) === false ? "사진을 읽는 Mac의 Olivia Worker를 연결해 주세요."
          : !canStart ? "Olivia Worker 연결 확인 중" : null}
        onClick={() => void start()}>
        {running ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : null}
        RAW 매칭 실행 ({selectionCount}장)
      </PhotoToolButton>
    </div>
    {running ? <div className={styles.rawCopyCard} role="status">
      <p>{progress?.message ?? "RAW 매칭 준비 중"} · {current.toLocaleString("ko-KR")}/{total.toLocaleString("ko-KR")}장</p>
      <progress max={100} value={rawMatchProgressPercent(current, total)} aria-label="RAW 매칭 진행률" />
    </div> : null}
    {error || job?.status === "FAILED" ? <div className={styles.rawCopyCard} role="alert">{error || job?.error || job?.message || "RAW 매칭 작업에 실패했습니다."}</div> : null}
    {job?.status === "CANCELED" ? <div className={styles.rawCopyCard} role="status">RAW 매칭 작업이 취소되었습니다.</div> : null}
    {result ? <div className={styles.rawCopyCard}>
      <h3>{result.missing || result.duplicates || result.failed ? "RAW 매칭 결과" : "RAW 매칭 및 복사 완료"}</h3>
      <p>선택 {result.selected}장 · 복사 완료 {result.copied}장 · RAW 못 찾음 {result.missing}장 · 중복 {result.duplicates}장 · 이미 있음 {result.alreadyCopied}장{result.failed ? ` · 오류 ${result.failed}장` : ""}</p>
      {result.outputDir ? <p className={styles.rawCopyLocation}>{result.outputDir}</p> : null}
      {resultGroups.map(({ key, label }) => {
        const issues = result.issues.filter(({ kind }) => kind === key);
        return issues.length ? <details key={key}>
          <summary>{label} {issues.length}장</summary>
          <ul>{issues.map(({ relativePath, fileName, detail }, index) => <li key={`${relativePath}-${index}`} title={relativePath}>{fileName} · {detail}</li>)}</ul>
        </details> : null;
      })}
    </div> : null}
  </section>;
}
