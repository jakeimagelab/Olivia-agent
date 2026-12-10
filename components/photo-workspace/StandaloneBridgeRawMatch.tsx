"use client";

import { useEffect, useId, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { FolderOpen, Link2, ScanSearch } from "lucide-react";
import { PHOTO_TASK_JOBS_CHANGED } from "@/components/olivia-os/usePhotoTaskJobs";
import { ConfirmDialog } from "@/components/workspace-shell/Feedback";
import { bridgeChatSourceNames, bridgeChatTargetLabel } from "@/lib/photo-bridge/chatPhotoScope";
import { reportBridgeChatJob, trackBridgeChatRemoteJob } from "@/lib/photo-bridge/chatPhotoJob";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import type { BridgePhotoToolTarget } from "@/lib/photo-bridge/photoToolLink";
import { BRIDGE_LOCAL_WORKER_ID } from "@/lib/photo-bridge/rawCopyPayload";
import { RAW_LOCAL_WORKER_OFFLINE, RAW_NAS_DISCONNECTED, RAW_STUDIO_WORKER_OFFLINE, rawCopyRegistrationMessage, rawMatchUnavailable } from "@/lib/photo-bridge/rawMatchWorkerMessages";
import { parseStandaloneRawNames, prepareStandaloneRawCopy } from "@/lib/photo-bridge/standaloneRawCopy";
import { readScreenshotFileNames } from "@/lib/selectMatch/browserOcr";
import type { RemoteJobProgress } from "@/lib/remote-jobs/progress";
import { useSharedPhotoWorkerStatus } from "@/lib/remote-jobs/useSharedPhotoWorkerStatus";
import {
  BRIDGE_RAW_CHECKED_ACTION, BRIDGE_RAW_OUTPUT_FOLDER,
  type BridgeRawCopyIssue, type BridgeRawCopyPayload, type BridgeRawCopyResult, type CheckedBridgeRawCopyPayload,
} from "@/lib/selectMatch/bridgeRawCopyTypes";
import { PhotoToolButton } from "./PhotoToolTheme";
import { RawMatchCounts, RawMatchProgress } from "./RawMatchStatus";
import { usePhotoStudioExecution } from "./PhotoStudioExecutionContext";
import { useBridgeChatAutostart } from "./useBridgeChatAutostart";
import { usePhotoToolRunCommand } from "./usePhotoToolRunCommand";
import { usePhotoToolProgress } from "./usePhotoToolProgress";
import { useRawMatchNasPath } from "./useRawMatchNasPath";
import styles from "./StandaloneBridgeRawMatch.module.css";

type Job = {
  id: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED";
  result?: BridgeRawCopyResult;
  progress?: RemoteJobProgress | null;
  error?: string | null;
  message?: string | null;
};

type RawOperation = CheckedBridgeRawCopyPayload | { mode: "open"; sourceKind: BridgeRawCopyPayload["sourceKind"]; copyJobId: string };
type Checked = { payload: BridgeRawCopyPayload; result: BridgeRawCopyResult };
type TransferJob = { id: string; mode: "copy" | "move"; sourceKind: BridgeRawCopyPayload["sourceKind"]; result: BridgeRawCopyResult };
type ActiveRequest = { job?: Job; cancel: boolean; scan: AbortController };

export type RawMatchFilenameInput = { active: boolean; text: string };

async function readJob(response: Response): Promise<Job> {
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok || typeof body.job?.id !== "string") {
    throw new Error(body?.error ?? "RAW 작업 상태를 읽지 못했습니다.");
  }
  return body.job as Job;
}

function showCount(count: number) {
  return count.toLocaleString("ko-KR") + "장";
}

function targetLabel(target: BridgePhotoToolTarget | null, whole: boolean, chat?: BridgeChatTaskHandoff) {
  if (whole || chat?.filter.mode === "all" && !chat.filter.rating && !chat.filter.color) return "폴더 전체 JPG";
  if (chat) return bridgeChatTargetLabel(chat.filter, target?.row?.source, target?.row?.selection_state.criteria.rating);
  const row = target?.row;
  if (!row) return "Bridge 선택";
  const criteria = row.selection_state.criteria;
  const rating = criteria.rating ? " ★" + criteria.rating : "";
  const color = criteria.color ? " · 컬러 라벨" : "";
  return bridgeChatSourceNames[row.source] + rating + color + " · Bridge 선택";
}

const rawIssueLabels = { missing: "RAW 못 찾음", duplicate: "중복", error: "오류" };
const jpgIssueLabels = { missing: "JPG 못 찾음", duplicate: "이름이 같은 JPG", error: "JPG 읽기 오류" };
function MatchIssues({ issues, labels = rawIssueLabels }: { issues: BridgeRawCopyIssue[]; labels?: typeof rawIssueLabels }) {
  return Object.entries(labels).map(([kind, label]) => {
    const items = issues.filter((entry) => entry.kind === kind);
    return items.length ? <details key={kind}>
      <summary>{label} {showCount(items.length)}</summary>
      <ul>{items.map(({ relativePath, fileName, detail }, index) => <li key={index} title={relativePath}>{fileName} · {detail}</li>)}</ul>
    </details> : null;
  });
}

function hasImageItem(transfer: DataTransfer) {
  return Array.from(transfer.items).some(({ type }) => type.startsWith("image/"));
}

export default function StandaloneBridgeRawMatch({
  target, whole: initialWhole, pendingReason, chat, autoReady, onReturn, filenameInput, setFilenameInput,
}: {
  target: BridgePhotoToolTarget | null;
  whole: boolean;
  pendingReason?: string | null;
  chat?: BridgeChatTaskHandoff;
  autoReady: boolean;
  onReturn: () => void;
  filenameInput: RawMatchFilenameInput;
  setFilenameInput: Dispatch<SetStateAction<RawMatchFilenameInput>>;
}) {
  const { workerPresence } = usePhotoStudioExecution();
  const { workers, state: connection } = useSharedPhotoWorkerStatus();
  const [wholeFolder, setWholeFolder] = useState(initialWhole);
  const [outputFolder, setOutputFolder] = useState(BRIDGE_RAW_OUTPUT_FOLDER);
  const [showFiles, setShowFiles] = useState(false);
  const [operation, setOperation] = useState<RawOperation["mode"] | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [transferJob, setTransferJob] = useState<TransferJob | null>(null);
  const [confirmMove, setConfirmMove] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [jpgIssues, setJpgIssues] = useState<BridgeRawCopyIssue[]>([]);
  const [readingImage, setReadingImage] = useState(false);
  const [imageMessage, setImageMessage] = useState<{ text: string; error: boolean } | null>(null);
  const active = useRef<ActiveRequest | null>(null);
  const imageRequest = useRef<AbortController | null>(null);
  const imagePicker = useRef<HTMLInputElement>(null);
  const moveButton = useRef<HTMLButtonElement>(null);
  const transferReasonId = useId();
  const filenameId = useId();
  useEffect(() => () => imageRequest.current?.abort(), []);

  const manual = !chat && filenameInput.active;
  const whole = !manual && wholeFolder;
  const names = useMemo(() => manual ? parseStandaloneRawNames(filenameInput.text) : undefined, [manual, filenameInput.text]);
  const { nasPath, nasPhotoPaths, linking } = useRawMatchNasPath(target,
    workerPresence.online === true && workerPresence.nasConnected !== false, !whole && !manual);
  const path = nasPath ?? target?.localPath;
  const local = Boolean(target?.localPath && !nasPath);
  const workerName = local ? "이 Mac" : "Mac Studio";
  const worker = local ? workers.find(({ workerId }) => workerId === BRIDGE_LOCAL_WORKER_ID) : workerPresence;
  const workerChecking = connection === "idle";
  const currentPreview = checked && checked.payload.jpgRoot.relativePath === path
    && checked.payload.sourceKind === (local ? "local" : "nas") ? checked : null;
  const transferResult = transferJob?.result;
  const previewResult = currentPreview?.result;
  const moveCount = previewResult?.preview?.movable;
  const count = previewResult?.selected ?? transferResult?.selected
    ?? names?.size ?? (whole ? target?.row?.selection_state.fileCount : target?.row?.selected_files.length);
  const paths = currentPreview?.payload.selectedJpgs.map(({ relativePath }) => relativePath) ?? (whole || manual ? [] : target?.row?.selected_files ?? []);
  const folderName = path?.split("/").slice(-2).join(" / ") || target?.root?.name;
  const output = outputFolder.trim();
  const workerReason = linking ? "NAS에서 같은 촬영 폴더를 확인하고 있습니다."
    : workerChecking ? workerName + " Worker 연결 확인 중"
      : worker?.online !== true ? local ? RAW_LOCAL_WORKER_OFFLINE : RAW_STUDIO_WORKER_OFFLINE
        : !local && worker.nasConnected === false ? RAW_NAS_DISCONNECTED : null;
  const previewReason = pendingReason ?? (!path ? "작업 폴더를 먼저 선택해 주세요."
    : (whole || manual) && local && !target?.root ? "이 Mac에서 작업 폴더 접근을 허용해 주세요."
    : manual && !names?.size ? "파일명을 입력하거나 이미지에서 읽어 주세요."
    : !manual && !whole && !count ? "선택된 JPG가 없습니다."
    : !output ? "촬영 폴더 안의 결과 폴더 이름을 입력해 주세요."
    : workerReason);
  const busyReason = operation ? "RAW 작업을 처리하고 있습니다." : readingImage ? "이미지에서 파일명을 읽고 있습니다." : null;
  const needsPreview = "미리 확인으로 RAW 찾는 위치와 작업 대상을 확인해 주세요.";
  const copyReason = busyReason ?? previewReason
    ?? (!previewResult ? needsPreview
      : !previewResult.preview?.found && !previewResult.alreadyCopied ? "복사할 수 있는 RAW가 없습니다." : null);
  const moveReason = busyReason ?? previewReason
    ?? (!previewResult ? needsPreview
      : moveCount === undefined ? workerName + "의 Olivia Worker를 업데이트해 주세요."
        : moveCount === 0 ? "이동할 수 있는 RAW가 없습니다." : null);
  const sharedReason = copyReason === moveReason ? copyReason : null;
  const sharedReasonId = sharedReason ? transferReasonId : undefined;
  const previewDisabled = busyReason ?? previewReason;
  const resultWorker = transferJob?.sourceKind === "local" ? workers.find(({ workerId }) => workerId === BRIDGE_LOCAL_WORKER_ID) : workerPresence;
  const openReason = !transferJob?.result.outputDir ? "생성된 결과 폴더가 없습니다."
    : resultWorker?.online !== true ? transferJob.sourceKind === "local" ? RAW_LOCAL_WORKER_OFFLINE : RAW_STUDIO_WORKER_OFFLINE
      : transferJob.sourceKind === "nas" && resultWorker.nasConnected === false ? RAW_NAS_DISCONNECTED : null;
  const progress = job?.progress;
  const progressMessage = progress?.message ?? (operation === "preview" ? "RAW 찾는 위치를 확인 중"
    : operation === "move" ? "RAW 이동을 준비하고 있습니다." : "RAW 복사를 준비하고 있습니다.");
  usePhotoToolProgress("RAW 매칭", Boolean(operation && !chat && !job), progress?.current ?? 0, progress?.total ?? count ?? 0, progressMessage);

  const cancelJob = async (current: ActiveRequest) => {
    if (!current.job) return;
    try {
      const next = await readJob(await fetch("/api/remote-jobs?id=" + encodeURIComponent(current.job.id), { method: "DELETE" }));
      setJob(next);
      window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
    } catch {
      current.cancel = false;
      setCancelRequested(false);
      setError("취소 요청을 보내지 못했습니다. 다시 시도해 주세요.");
    }
  };

  const cancel = async () => {
    const current = active.current;
    if (!current || current.cancel) return;
    current.cancel = true;
    current.scan.abort();
    setCancelRequested(true);
    await cancelJob(current);
  };

  const send = async (payload: RawOperation, current: ActiveRequest, command?: BridgeChatTaskHandoff) => {
    const next = await readJob(await fetch("/api/remote-jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: BRIDGE_RAW_CHECKED_ACTION, payload, ...(payload.sourceKind === "local" ? { target_worker: BRIDGE_LOCAL_WORKER_ID } : {}) }),
    }));
    let remoteJob = next;
    current.job = remoteJob;
    setJob(remoteJob);
    if (command) {
      trackBridgeChatRemoteJob(command.id, remoteJob.id);
      const registration = payload.mode === "copy" ? rawCopyRegistrationMessage(remoteJob.status) : undefined;
      if (registration) reportBridgeChatJob(command, "running", registration, 0, count);
    }
    window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
    if (current.cancel) await cancelJob(current);
    let pollErrors = 0;
    while (remoteJob.status === "QUEUED" || remoteJob.status === "RUNNING") {
      await new Promise((resolve) => setTimeout(resolve, 1_250));
      try {
        remoteJob = await readJob(await fetch("/api/remote-jobs?id=" + encodeURIComponent(next.id), { cache: "no-store" }));
        pollErrors = 0;
      } catch (cause) {
        if (++pollErrors >= 3) throw cause;
        continue;
      }
      current.job = remoteJob;
      setJob(remoteJob);
      const started = payload.mode === "copy" && remoteJob.status === "RUNNING" ? rawCopyRegistrationMessage(remoteJob.status) : undefined;
      if (started) {
        reportBridgeChatJob(command, "running", [started, remoteJob.progress?.message].filter(Boolean).join(" "),
          remoteJob.progress?.current, remoteJob.progress?.total ?? count);
      } else if (payload.mode !== "open" && remoteJob.progress) {
        reportBridgeChatJob(command, "running", remoteJob.progress.message, remoteJob.progress.current, remoteJob.progress.total);
      }
    }
    window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
    if (remoteJob.status === "FAILED") {
      const message = remoteJob.error ?? remoteJob.message ?? "RAW 작업에 실패했습니다.";
      throw new Error(message.includes("지원하지 않는 Worker action") ? workerName + "의 Olivia Worker를 업데이트해 주세요." : message);
    }
    return remoteJob;
  };

  const inspect = async (current: ActiveRequest, command?: BridgeChatTaskHandoff): Promise<Checked | null> => {
    setOperation("preview");
    const preparedScope = await prepareStandaloneRawCopy({
      selection: target?.row ?? null, root: target?.root ?? null, localPath: target?.localPath, nasPath, nasPhotoPaths, whole,
      names, signal: current.scan.signal,
    }).catch((cause: unknown) => {
      if (current.cancel) return null;
      throw cause;
    });
    if (current.cancel || !preparedScope) return null;
    const { payload, jpgIssues } = preparedScope;
    setJpgIssues(jpgIssues);
    if (!payload.selectedJpgs.length) throw new Error("매칭할 수 있는 JPG가 없습니다. 아래 파일명 목록을 확인해 주세요.");
    if (chat?.count !== undefined && payload.selectedJpgs.length !== chat.count || chat && whole && !chat.confirmWhole && payload.selectedJpgs.length >= 500) {
      throw new Error("확인한 뒤 JPG 장수가 바뀌었습니다. 채팅에서 대상을 다시 확인해 주세요.");
    }
    const next = await send({ ...payload, outputFolder: output, mode: "preview" }, current, command);
    if (current.cancel || next.status === "CANCELED") return null;
    if (!next.result?.preview) throw new Error("RAW 미리 확인 결과를 받지 못했습니다.");
    const prepared = { payload, result: next.result };
    setChecked(prepared);
    return prepared;
  };

  const run = async (mode: RawOperation["mode"], task = chat) => {
    const blocked = active.current || imageRequest.current ? busyReason ?? "RAW 작업을 처리하고 있습니다."
      : mode === "open" ? openReason : mode === "move" ? moveReason : previewReason;
    if (blocked) {
      if (mode === "copy") reportBridgeChatJob(task, "error", rawMatchUnavailable(blocked));
      return;
    }
    const current: ActiveRequest = { cancel: false, scan: new AbortController() };
    active.current = current;
    setConfirmMove(false);
    setOperation(mode);
    setJob(null);
    setError("");
    setNotice("");
    setCancelRequested(false);
    const command = mode === "copy" ? task : undefined;
    try {
      if (mode === "open") {
        if (!transferJob) return;
        const opened = await send({ mode, copyJobId: transferJob.id, sourceKind: transferJob.sourceKind }, current);
        if (opened.status !== "COMPLETED") throw new Error("결과 폴더 열기가 취소되었습니다.");
        setNotice((transferJob.sourceKind === "local" ? "이 Mac" : "Mac Studio") + "의 Finder에서 결과 폴더를 열었습니다.");
        return;
      }
      setTransferJob(null);
      reportBridgeChatJob(command, "running", "RAW 매칭 대상을 미리 확인하고 있습니다.", 0, count, undefined, () => void cancel());
      if (mode === "preview") {
        setChecked(null);
        setJpgIssues([]);
      }
      const prepared = (mode === "preview" ? null : currentPreview) ?? await inspect(current, command);
      if (!prepared || current.cancel) {
        setNotice("RAW 작업을 취소했습니다.");
        reportBridgeChatJob(command, "cancelled", "RAW 매칭을 취소했습니다.");
        return;
      }
      if (mode === "preview") return;
      const preview = prepared.result.preview;
      const countToTransfer = mode === "move" ? preview?.movable : (preview?.found ?? 0) + prepared.result.alreadyCopied;
      const verb = mode === "move" ? "이동" : "복사";
      if (!preview?.key || !countToTransfer) {
        reportBridgeChatJob(command, "error", rawMatchUnavailable(verb + "할 수 있는 RAW가 없습니다. 미리 확인 결과를 확인해 주세요."));
        return;
      }
      current.job = undefined;
      setOperation(mode);
      setJob(null);
      const next = await send({ ...prepared.payload, mode, outputFolder: output, previewKey: preview.key }, current, command);
      setChecked(null);
      const result = next.result;
      const transferred = mode === "move" ? result?.moved : result?.copied;
      if (next.status === "CANCELED") {
        const message = "남은 RAW " + verb + "를 취소했습니다." + (transferred === undefined ? "" : " " + verb + " 완료 " + showCount(transferred));
        setNotice(message);
        reportBridgeChatJob(command, "cancelled", message);
        return;
      }
      if (!result || transferred === undefined) throw new Error("RAW " + verb + " 결과를 확인하지 못했습니다.");
      setTransferJob({ id: next.id, mode, sourceKind: prepared.payload.sourceKind, result });
      reportBridgeChatJob(command, result.failed ? "error" : "done",
        ["선택 " + showCount(result.selected), verb + " 완료 " + showCount(transferred), "RAW 못 찾음 " + showCount(result.missing),
          "중복 " + showCount(result.duplicates), "이미 있음 " + showCount(result.alreadyCopied), "오류 " + showCount(result.failed)].join(" · "),
        result.selected, result.selected);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "RAW 작업을 완료하지 못했습니다.";
      if (mode !== "open") setChecked(null);
      setError(message);
      reportBridgeChatJob(command, "error", rawMatchUnavailable(message));
    } finally {
      active.current = null;
      setOperation(null);
      setCancelRequested(false);
    }
  };

  const execute = (task = chat) => run("copy", task);
  useBridgeChatAutostart(chat, autoReady && !operation && !linking && !workerChecking, execute);
  usePhotoToolRunCommand(async (task) => {
    if (transferJob && !transferJob.result.failed) {
      const verb = transferJob.mode === "move" ? "이동" : "복사";
      reportBridgeChatJob(task, "done", "현재 결과 폴더로 RAW " + verb + "를 이미 완료했습니다.");
      return;
    }
    await execute(task);
  });

  const changeTarget = () => {
    setChecked(null);
    setTransferJob(null);
    setConfirmMove(false);
    setJpgIssues([]);
    setError("");
    setNotice("");
  };
  const recognizeImage = async (file: File) => {
    if (active.current || imageRequest.current) return;
    const request = new AbortController();
    imageRequest.current = request;
    changeTarget();
    setReadingImage(true);
    setImageMessage(null);
    try {
      const recognized = parseStandaloneRawNames((await readScreenshotFileNames(file, request.signal)).join("\n"));
      if (request.signal.aborted) return;
      if (!recognized.size) throw new Error("이미지에서 파일명을 찾지 못했습니다.");
      setFilenameInput((current) => {
        const existing = parseStandaloneRawNames(current.text);
        const newNames = [...recognized].filter(([stem]) => !existing.has(stem)).map(([, name]) => name);
        return { ...current, text: [current.text.trim(), ...newNames].filter(Boolean).join("\n") };
      });
      setImageMessage({ error: false, text: `이미지에서 파일명 ${recognized.size.toLocaleString("ko-KR")}개를 읽었습니다. 목록을 확인해 주세요.` });
    } catch (cause) {
      if (!request.signal.aborted) setImageMessage({ error: true, text: cause instanceof Error ? cause.message : "이미지에서 파일명을 읽지 못했습니다." });
    } finally {
      imageRequest.current = null;
      if (!request.signal.aborted) setReadingImage(false);
    }
  };
  const result = transferResult ?? previewResult;
  const moved = transferJob?.mode === "move";
  return <section className={styles.workspace} aria-labelledby="bridge-raw-match-title">
    <div className={styles.card}>
      <h2 id="bridge-raw-match-title"><Link2 size={18} aria-hidden="true" />{folderName ?? "RAW 매칭"}</h2>
      <div className={styles.settings}>
        <div>
          <h3>대상</h3>
          <p>{manual ? `입력한 파일명 ${names?.size.toLocaleString("ko-KR")}개`
            : targetLabel(target, whole, chat) + " · " + (count === undefined ? "미리 확인에서 장수 확인" : showCount(count))}</p>
          {!chat && !manual && (local && target?.root || target?.nasPath) ? <label className={styles.scope}>
            <input type="checkbox" checked={whole} disabled={Boolean(operation)} onChange={(event) => {
              setWholeFolder(event.target.checked);
              changeTarget();
            }} />폴더 전체 JPG
          </label> : null}
          {!chat ? <PhotoToolButton aria-expanded={manual} aria-controls={manual ? filenameId : undefined} disabled={Boolean(busyReason)} onClick={() => {
            setFilenameInput((current) => ({ ...current, active: !current.active }));
            changeTarget();
          }}>{manual ? "파일명 입력 닫기" : "파일명 직접 입력"}</PhotoToolButton> : null}
          {paths.length ? <details open={showFiles} onToggle={(event) => setShowFiles(event.currentTarget.open)}>
            <summary>대상 파일 목록 보기</summary>
            {showFiles ? <ul className={styles.files}>{paths.map((name) => <li key={name}>{name}</li>)}</ul> : null}
          </details> : null}
        </div>
        <div>
          <h3>RAW 찾는 위치</h3>
          <p>각 JPG의 바로 위 폴더 → 촬영 폴더 전체</p>
          <p>파일명과 촬영시각이 일치하는 RAW를 찾습니다.</p>
          {previewResult?.preview?.parentFolders?.length ? <details>
            <summary>검색 위치 보기</summary>
            <ol className={styles.files}>
              <li>바로 위 폴더<ul>{previewResult.preview.parentFolders.map((folder) => <li key={folder}>{folder}</li>)}</ul></li>
              <li>촬영 폴더 전체<ul>{previewResult.preview.shootFolders?.map((folder) => <li key={folder}>{folder}</li>)}</ul></li>
            </ol>
          </details> : null}
        </div>
        <label className={styles.output}>
          <strong>결과 폴더</strong>
          <input value={outputFolder} disabled={Boolean(operation)} placeholder={BRIDGE_RAW_OUTPUT_FOLDER} onChange={(event) => {
            setOutputFolder(event.target.value);
            changeTarget();
          }} />
          <span>촬영 폴더 기준. 하위 경로 입력 가능</span>
        </label>
      </div>
      {manual ? <div className={styles.filenameInput} id={filenameId}
        onDragEnter={(event) => { if (hasImageItem(event.dataTransfer)) event.stopPropagation(); }}
        onDragLeave={(event) => { if (hasImageItem(event.dataTransfer)) event.stopPropagation(); }}
        onDragOver={(event) => {
          if (!hasImageItem(event.dataTransfer)) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = busyReason ? "none" : "copy";
        }}
        onDrop={(event) => {
          const file = Array.from(event.dataTransfer.files).find(({ type }) => type.startsWith("image/"));
          if (!file) return;
          event.preventDefault();
          event.stopPropagation();
          void recognizeImage(file);
        }}>
        <label htmlFor={filenameId + "-text"}>파일명 목록</label>
        <textarea id={filenameId + "-text"} rows={4} value={filenameInput.text} disabled={Boolean(busyReason)}
          aria-describedby={filenameId + "-help"} placeholder={"R5K05250.JPG\nDSC00909"}
          onChange={(event) => {
            setFilenameInput({ active: true, text: event.target.value });
            setImageMessage(null);
            changeTarget();
          }}
          onPaste={(event) => {
            const file = Array.from(event.clipboardData.files).find(({ type }) => type.startsWith("image/"));
            if (!file) return;
            event.preventDefault();
            void recognizeImage(file);
          }} />
        <div className={styles.actions}>
          <input ref={imagePicker} type="file" accept="image/*" hidden onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void recognizeImage(file);
          }} />
          <PhotoToolButton disabled={Boolean(busyReason)} onClick={() => imagePicker.current?.click()}>
            <ScanSearch size={15} aria-hidden="true" />{readingImage ? "이미지 읽는 중…" : "이미지에서 파일명 읽기"}
          </PhotoToolButton>
          <p id={filenameId + "-help"}>파일명은 줄바꿈 또는 쉼표로 구분하세요. 스크린샷을 끌어놓거나 붙여넣어도 됩니다.</p>
        </div>
        {imageMessage ? <p role={imageMessage.error ? "alert" : "status"}>{imageMessage.text}</p> : null}
      </div> : null}
      <div className={styles.actions}>
        <PhotoToolButton disabled={Boolean(previewDisabled && previewDisabled === sharedReason)}
          aria-describedby={previewDisabled === sharedReason ? sharedReasonId : undefined}
          disabledReason={previewDisabled === sharedReason ? null : previewDisabled}
          onClick={() => void run("preview")}><ScanSearch size={15} />미리 확인</PhotoToolButton>
        <PhotoToolButton variant="primary" disabled={Boolean(sharedReason)} aria-describedby={sharedReasonId}
          disabledReason={sharedReason ? null : copyReason} onClick={() => void execute()}>RAW 복사 실행</PhotoToolButton>
        <PhotoToolButton ref={moveButton} disabled={Boolean(sharedReason)} aria-describedby={sharedReasonId}
          disabledReason={sharedReason ? null : moveReason} onClick={() => setConfirmMove(true)}>RAW 이동 실행</PhotoToolButton>
        {operation && operation !== "open" ? <PhotoToolButton variant="cancel" disabledReason={cancelRequested ? "취소 요청을 처리하고 있습니다." : null} onClick={() => void cancel()}>취소</PhotoToolButton> : null}
      </div>
      {sharedReason ? <p id={transferReasonId}>{sharedReason}</p> : null}
    </div>
    {operation && operation !== "open" ? <div className={styles.card}>
      <RawMatchProgress message={progressMessage} current={progress?.current ?? 0} total={progress?.total ?? count ?? 0} />
    </div> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {jpgIssues.length ? <div className={styles.card}>
      <h3>입력한 파일명 · JPG 확인 필요 {jpgIssues.length.toLocaleString("ko-KR")}개</h3>
      <MatchIssues issues={jpgIssues} labels={jpgIssueLabels} />
    </div> : null}
    {result ? <div className={styles.card}>
      <h3>{moved ? "RAW 이동 결과" : transferResult ? "RAW 복사 결과" : "미리 확인 결과"} · 선택 {showCount(result.selected)}</h3>
      <RawMatchCounts counts={[
        moved ? { label: "이동 완료", value: result.moved ?? 0 }
          : transferResult ? { label: "복사 완료", value: result.copied } : { label: "찾음", value: result.preview?.found ?? 0 },
        { label: "못 찾음", value: result.missing },
        { label: "중복", value: result.duplicates },
        { label: "이미 있음", value: result.alreadyCopied },
        ...(result.failed ? [{ label: "오류", value: result.failed, color: "var(--tool-run)" }] : []),
      ]} />
      {result.outputDir ? <p className={styles.path}>{result.outputDir}</p> : null}
      <MatchIssues issues={result.issues} />
      {transferJob ? <div className={styles.actions}>
        <PhotoToolButton disabledReason={busyReason ?? openReason} onClick={() => void run("open")}><FolderOpen size={15} />결과 폴더 열기</PhotoToolButton>
        <PhotoToolButton variant="cancel" onClick={onReturn}>Bridge로</PhotoToolButton>
      </div> : null}
    </div> : null}
    {confirmMove && !moveReason && moveCount ? <ConfirmDialog
      title={"RAW " + showCount(moveCount) + "을 이동할까요?"}
      description={(previewResult?.outputDir ?? output) + "에 저장한 파일을 검증한 뒤 기존 위치에서 RAW 원본을 제거합니다. 연결된 XMP도 결과 폴더에 복사됩니다."}
      confirmLabel="RAW 이동"
      onCancel={() => {
        setConfirmMove(false);
        moveButton.current?.focus();
      }}
      onConfirm={() => void run("move")}
    /> : null}
  </section>;
}
