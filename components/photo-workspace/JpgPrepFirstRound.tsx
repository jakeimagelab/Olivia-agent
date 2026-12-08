"use client";

import { FolderInput } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import { PHOTO_TASK_JOBS_CHANGED } from "@/components/olivia-os/usePhotoTaskJobs";
import Modal from "@/components/ui/Modal";
import { readDroppedPhotoFolder, supportsPhotoFolderDrop } from "@/lib/photo/folderDrop";
import { usePhotoFolderPicker } from "@/lib/photo/useFolderPicker";
import {
  FIRST_ROUND_JPG_ACTION, FIRST_ROUND_JPG_DIRECTORY,
  type FirstRoundJpgProgress, type FirstRoundJpgResult,
} from "@/lib/photo-workspace/firstRoundJpg";
import { moveFirstRoundJpgsInBrowser, readFirstRoundJpgNames } from "@/lib/photo-workspace/firstRoundJpgBrowser";
import type { RemoteJobProgress } from "@/lib/remote-jobs/progress";
import { PhotoToolButton } from "./PhotoToolTheme";
import { usePhotoStudioExecution } from "./PhotoStudioExecutionContext";
import { usePhotoToolProgress } from "./usePhotoToolProgress";
import theme from "./PhotoToolTheme.module.css";
import styles from "./JpgPrepFirstRound.module.css";

export type FirstRoundJpgTarget = { label: string } & (
  { kind: "local"; jpgFolder: FileSystemDirectoryHandle } | { kind: "nas"; path: string }
);

type RemoteJob = {
  id: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED";
  result?: FirstRoundJpgResult | null;
  progress?: RemoteJobProgress | null;
  error?: string | null;
  message?: string | null;
};

async function readJob(response: Response): Promise<RemoteJob> {
  const body = await response.json().catch(() => null);
  if (!response.ok || typeof body?.job?.id !== "string") throw new Error(body?.error ?? "1차보정본 작업을 확인하지 못했습니다.");
  return body.job;
}

async function moveOnNas(path: string, names: string[], onProgress: FirstRoundJpgProgress) {
  let job = await readJob(await fetch("/api/remote-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: FIRST_ROUND_JPG_ACTION, payload: { source_relative_path: path, reference_names: names } }),
  }));
  window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
  let failures = 0;
  while (job.status === "QUEUED" || job.status === "RUNNING") {
    await new Promise((resolve) => setTimeout(resolve, 1_250));
    try {
      job = await readJob(await fetch("/api/remote-jobs?id=" + encodeURIComponent(job.id), { cache: "no-store" }));
      failures = 0;
    } catch (cause) {
      if (++failures >= 3) throw cause;
      continue;
    }
    if (job.progress) await onProgress(job.progress.current ?? 0, job.progress.total ?? 0, job.progress.message);
  }
  window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
  if (job.status === "FAILED" || !job.result && job.status !== "CANCELED") {
    const message = job.error ?? job.message ?? "1차보정본을 옮기지 못했습니다.";
    throw new Error(message.includes("지원하지 않는 Worker action") ? "Mac Studio의 Olivia Worker를 업데이트해 주세요." : message);
  }
  return { result: job.result ?? null, canceled: job.status === "CANCELED" };
}

const issueLabels = {
  missing: "미발견",
  duplicate: "동명 파일",
  conflict: "이미 있는 파일",
  error: "이동 오류",
} as const;

export function JpgPrepFirstRound({ target, open, setOpen }: {
  target: FirstRoundJpgTarget;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const { workerPresence } = usePhotoStudioExecution();
  const { pick, supported, error: pickerError } = usePhotoFolderPicker();
  const inFlight = useRef(false);
  const reopen = useRef<HTMLButtonElement>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [referenceName, setReferenceName] = useState("");
  const [progress, setProgress] = useState({ current: 0, total: 0, message: "" });
  const [result, setResult] = useState<FirstRoundJpgResult | null>(null);
  const [error, setError] = useState("");
  const unavailableReason = target.kind === "nas" && workerPresence.online !== true
    ? workerPresence.online === false ? "Mac Studio의 Olivia Worker를 연결해 주세요." : "Mac Studio Worker 연결 확인 중"
    : null;
  const disabledReason = busy ? "1차보정본을 옮기는 중입니다." : unavailableReason;
  usePhotoToolProgress("1차보정본 이동", busy && target.kind === "local", progress.current, progress.total, progress.message);

  const close = () => {
    setOpen(false);
    setDragging(false);
    requestAnimationFrame(() => reopen.current?.focus({ preventScroll: true }));
  };

  const run = async (readFolder: () => Promise<FileSystemDirectoryHandle | null>) => {
    if (inFlight.current || unavailableReason) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setProgress({ current: 0, total: 0, message: "1차작업본 폴더의 JPG 파일명을 읽는 중" });
    const onProgress: FirstRoundJpgProgress = (current, total, message) => setProgress({ current, total, message });
    try {
      const reference = await readFolder();
      if (!reference) return;
      setResult(null);
      setReferenceName(reference.name);
      if (target.kind === "local" && (await reference.resolve(target.jpgFolder) || await target.jpgFolder.resolve(reference))) {
        throw new Error("미리 전달한 사진이 담긴 별도 폴더를 놓아 주세요.");
      }
      const names = await readFirstRoundJpgNames(reference);
      if (target.kind === "local") {
        const move = () => moveFirstRoundJpgsInBrowser(target.jpgFolder, names, onProgress);
        const moved = navigator.locks
          ? await navigator.locks.request("first-round-jpg:" + target.label.normalize("NFC"), { ifAvailable: true }, (lock) => lock ? move() : null)
          : await move();
        if (!moved) throw new Error("이 촬영 폴더의 1차보정본을 옮기는 중입니다.");
        setResult(moved);
      } else {
        setProgress({ current: 0, total: 0, message: "Mac Studio에서 같은 파일명을 확인하는 중" });
        const moved = await moveOnNas(target.path, names, onProgress);
        setResult(moved.result);
        if (moved.canceled) setError("남은 파일 이동을 취소했습니다.");
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : "1차작업본 폴더를 처리하지 못했습니다.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const preventFolderDrag = (event: DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };
  const canDrop = supportsPhotoFolderDrop();
  return <span className={styles.trigger} onDragOver={preventFolderDrag} onDrop={preventFolderDrag}>
    <PhotoToolButton ref={reopen} onClick={() => setOpen(true)}>1차작업본</PhotoToolButton>
    <Modal title="1차작업본이 있나요?" open={open} onClose={close} width={500}>
      <div className={`${theme.lightTool} ${styles.body}`}>
        <p className={styles.scope}>대상 <strong>{target.label}</strong> · JPG전체</p>
        <div className={styles.dropZone} data-dragging={dragging}
          onDragOver={(event) => {
            if (!preventFolderDrag(event)) return;
            event.dataTransfer.dropEffect = disabledReason || !canDrop ? "none" : "copy";
            setDragging(!disabledReason && canDrop);
          }}
          onDragLeave={(event) => {
            if (!preventFolderDrag(event)) return;
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
          }}
          onDrop={(event) => {
            if (!preventFolderDrag(event)) return;
            setDragging(false);
            if (!disabledReason) void run(() => readDroppedPhotoFolder(event.dataTransfer));
          }}>
          <FolderInput size={24} aria-hidden="true" />
          <strong>{canDrop ? "미리 전달한 사진 폴더를 여기에 놓으세요." : "미리 전달한 사진 폴더를 선택하세요."}</strong>
          <p>이름이 일치하는 JPG는 JPG전체/{FIRST_ROUND_JPG_DIRECTORY}으로 이동합니다.</p>
          {supported ? <PhotoToolButton variant="primary" autoFocus disabledReason={disabledReason} onClick={() => void run(() => pick("read"))}>폴더 선택</PhotoToolButton>
            : disabledReason || !canDrop ? <p>{disabledReason || "Chrome 또는 Edge에서 폴더를 열 수 있습니다."}</p> : null}
        </div>
        {busy ? <div className={styles.progress} role="status">
          <span>{referenceName ? referenceName + " · " : ""}{progress.message}</span>
          {progress.total ? <progress max={progress.total} value={progress.current} aria-label="1차보정본 이동 진행률" /> : null}
        </div> : null}
        {result ? <div className={styles.result}>
          <strong role="status">{referenceName} · {result.count.toLocaleString("ko-KR")}개 파일명 확인 · {result.moved.toLocaleString("ko-KR")}장 이동 완료</strong>
          {Object.entries(issueLabels).map(([kind, label]) => {
            const items = result.issues.filter((item) => item.kind === kind);
            return items.length ? <details key={kind}>
              <summary>{label} {items.length.toLocaleString("ko-KR")}건</summary>
              <ul>{items.map(({ name, detail }) => <li key={name}>{name}{detail ? " · " + detail : ""}</li>)}</ul>
            </details> : null;
          })}
        </div> : null}
        {error || !result && pickerError ? <p className={styles.error} role="alert">{error || pickerError}</p> : null}
        <div className={styles.actions}><PhotoToolButton variant="cancel" onClick={close}>{result ? "닫기" : "나중에"}</PhotoToolButton></div>
      </div>
    </Modal>
  </span>;
}
