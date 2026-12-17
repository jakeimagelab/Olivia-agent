"use client";

import { useEffect, useId, useMemo, useRef, useState, type Dispatch, type DragEvent, type ReactNode, type SetStateAction } from "react";
import { FolderOpen, Link2, ScanSearch } from "lucide-react";
import { PHOTO_TASK_JOBS_CHANGED } from "@/components/olivia-os/usePhotoTaskJobs";
import PhotoSourcePicker from "@/components/photo-classifier/PhotoSourcePicker";
import { ConfirmDialog } from "@/components/workspace-shell/Feedback";
import { WorkPanel } from "@/components/workspace-shell/WorkPanel";
import type { RawSearchDirectory } from "@/lib/photo-bridge/browserRawSearchFolder";
import { bridgeChatSourceNames, bridgeChatTargetLabel } from "@/lib/photo-bridge/chatPhotoScope";
import { reportBridgeChatJob, trackBridgeChatRemoteJob } from "@/lib/photo-bridge/chatPhotoJob";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import type { BridgePhotoToolTarget } from "@/lib/photo-bridge/photoToolLink";
import { BRIDGE_LOCAL_WORKER_ID } from "@/lib/photo-bridge/rawCopyPayload";
import { readDroppedPhotoFolder } from "@/lib/photo/folderDrop";
import { RAW_LOCAL_WORKER_OFFLINE, RAW_STUDIO_WORKER_OFFLINE, rawCopyRegistrationMessage, rawMatchUnavailable } from "@/lib/photo-bridge/rawMatchWorkerMessages";
import { addDuplicateJpgTimes, parseStandaloneRawNames, prepareStandaloneRawCopy, readStandaloneJpgCaptureTime, shootFolder, standaloneRawMatchFiles } from "@/lib/photo-bridge/standaloneRawCopy";
import { readScreenshotFileNames } from "@/lib/selectMatch/browserOcr";
import { executeBrowserBridgeRawMatch, previewBrowserBridgeRawMatch, type BrowserBridgeRawMatchPlan } from "@/lib/selectMatch/browserBridgeRawMatch";
import { ensureLocalFolderPermission, type LocalFileMatchProgress } from "@/lib/selectMatch/localFileMatch";
import type { RemoteJobProgress } from "@/lib/remote-jobs/progress";
import { useSharedPhotoWorkerStatus } from "@/lib/remote-jobs/useSharedPhotoWorkerStatus";
import {
  BRIDGE_RAW_CHECKED_ACTION, BRIDGE_RAW_OUTPUT_FOLDER,
  type BridgeRawCopyIssue, type BridgeRawCopyResult, type BridgeRawSearchPayload, type CheckedBridgeRawCopyPayload,
} from "@/lib/selectMatch/bridgeRawCopyTypes";
import { PhotoToolButton } from "./PhotoToolTheme";
import { RawMatchCounts, RawMatchProgress } from "./RawMatchStatus";
import { usePhotoStudioExecution } from "./PhotoStudioExecutionContext";
import { useBridgeChatAutostart } from "./useBridgeChatAutostart";
import { usePhotoToolRunCommand } from "./usePhotoToolRunCommand";
import { usePhotoToolProgress } from "./usePhotoToolProgress";
import styles from "./StandaloneBridgeRawMatch.module.css";

type Job = {
  id: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED";
  result?: BridgeRawCopyResult;
  progress?: RemoteJobProgress | null;
  error?: string | null;
  message?: string | null;
};

type SourceKind = BridgeRawSearchPayload["sourceKind"];
type BrowserRawDirectory = { sourceKind: "browser"; handle: FileSystemDirectoryHandle; label: string };
type BrowserRawInput = {
  handle: FileSystemDirectoryHandle;
  referenceFolder?: FileSystemDirectoryHandle;
  files: BridgeRawSearchPayload["files"];
  includeSubfolders: boolean;
  output: string;
};
type RawOperation = CheckedBridgeRawCopyPayload | { mode: "open"; sourceKind: SourceKind; copyJobId: string };
type RemoteChecked = { input: BridgeRawSearchPayload; payload: BridgeRawSearchPayload; result: BridgeRawCopyResult };
type Checked = RemoteChecked | { input: BrowserRawInput; plan: BrowserBridgeRawMatchPlan; result: BridgeRawCopyResult };
type TransferJob = { input: BridgeRawSearchPayload; id: string; mode: "copy" | "move"; sourceKind: SourceKind; result: BridgeRawCopyResult }
  | { input: BrowserRawInput; mode: "copy" | "move"; result: BridgeRawCopyResult };
type ActiveRequest = { job?: Job; cancel: boolean; scan: AbortController; browserMove?: boolean };

export type RawMatchFilenameInput = { active: boolean; text: string };
const emptySelection: string[] = [];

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

function targetLabel(target: BridgePhotoToolTarget | null, chat?: BridgeChatTaskHandoff) {
  if (chat?.filter.mode === "all" && !chat.filter.rating && !chat.filter.color) return "폴더 전체 JPG";
  if (chat) return bridgeChatTargetLabel(chat.filter, target?.row?.source, target?.row?.selection_state.criteria.rating);
  const row = target?.row;
  if (!row) return "Bridge 선택";
  const criteria = row.selection_state.criteria;
  const rating = criteria.rating ? " ★" + criteria.rating : "";
  const color = criteria.color ? " · 컬러 라벨" : "";
  return bridgeChatSourceNames[row.source] + rating + color + " · Bridge 선택";
}

const rawIssueLabels = { missing: "RAW 못 찾음", duplicate: "중복", error: "오류" };
function MatchIssues({ issues }: { issues: BridgeRawCopyIssue[] }) {
  return Object.entries(rawIssueLabels).map(([kind, label]) => {
    const items = issues.filter((entry) => entry.kind === kind);
    return items.length ? <details key={kind}>
      <summary>{label} {showCount(items.length)}</summary>
      <ul>{items.map(({ relativePath, fileName, detail }, index) => <li key={index} title={relativePath}>{fileName} · {detail}</li>)}</ul>
    </details> : null;
  });
}

function MatchedFiles({ files, alreadyCopied }: {
  files: NonNullable<NonNullable<BridgeRawCopyResult["preview"]>["files"]>;
  alreadyCopied: boolean;
}) {
  const matching = files.filter((file) => file.alreadyCopied === alreadyCopied);
  if (!matching.length) return null;
  return <details>
    <summary>{alreadyCopied ? "이미 있음" : "찾음"} {showCount(matching.length)}</summary>
    <ul className={styles.files}>{matching.map(({ relativePath }, index) => <li key={index}>{relativePath}</li>)}</ul>
  </details>;
}

function hasImageItem(transfer: DataTransfer) {
  return Array.from(transfer.items).some(({ type }) => type.startsWith("image/"));
}

export default function StandaloneBridgeRawMatch({
  target, chat, jpgFolderHint, onReturn, filenameInput, setFilenameInput, panelClass, changingJpgFolder, children,
}: {
  target: BridgePhotoToolTarget | null;
  chat?: BridgeChatTaskHandoff;
  jpgFolderHint?: string;
  onReturn: () => void;
  filenameInput: RawMatchFilenameInput;
  setFilenameInput: Dispatch<SetStateAction<RawMatchFilenameInput>>;
  panelClass: string;
  changingJpgFolder: boolean;
  children: ReactNode;
}) {
  const { workerPresence } = usePhotoStudioExecution();
  const { workers, state: connection } = useSharedPhotoWorkerStatus();
  const [rawDirectory, setRawDirectory] = useState<RawSearchDirectory | BrowserRawDirectory>();
  const [includeSubfolders, setIncludeSubfolders] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerWorker, setPickerWorker] = useState<string>();
  const [checkingRawFolder, setCheckingRawFolder] = useState(false);
  const [folderError, setFolderError] = useState("");
  const [outputFolder, setOutputFolder] = useState(BRIDGE_RAW_OUTPUT_FOLDER);
  const [showFiles, setShowFiles] = useState(false);
  const [operation, setOperation] = useState<RawOperation["mode"] | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [lastTransfer, setTransferJob] = useState<TransferJob | null>(null);
  const [confirmMove, setConfirmMove] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [localProgress, setLocalProgress] = useState<LocalFileMatchProgress | null>(null);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [readingImage, setReadingImage] = useState(false);
  const [imageMessage, setImageMessage] = useState<{ text: string; error: boolean } | null>(null);
  const active = useRef<ActiveRequest | null>(null);
  const rawFolderRequest = useRef<AbortController | null>(null);
  const imageRequest = useRef<AbortController | null>(null);
  const imagePicker = useRef<HTMLInputElement>(null);
  const moveButton = useRef<HTMLButtonElement>(null);
  const transferReasonId = useId();
  const filenameId = useId();
  useEffect(() => () => {
    imageRequest.current?.abort();
    rawFolderRequest.current?.abort();
    if (active.current?.browserMove) active.current.scan.abort();
  }, []);

  const manual = filenameInput.active;
  const names = useMemo(() => manual ? parseStandaloneRawNames(filenameInput.text) : undefined, [manual, filenameInput.text]);
  const selectedPaths = target?.row?.selected_files ?? emptySelection;
  const files = useMemo(() => standaloneRawMatchFiles(selectedPaths, names), [selectedPaths, names]);
  const knownNasJpgFolder = target?.nasPath ?? target?.row?.nas_path ?? undefined;
  const output = outputFolder.trim();
  const referenceFolder = target?.root ?? undefined;
  const browserInput = useMemo<BrowserRawInput | null>(() => rawDirectory?.sourceKind === "browser" ? {
    handle: rawDirectory.handle, referenceFolder, files, includeSubfolders, output,
  } : null, [files, includeSubfolders, output, rawDirectory, referenceFolder]);
  const input = useMemo(() => rawDirectory && rawDirectory.sourceKind !== "browser" ? prepareStandaloneRawCopy({
    sourceKind: rawDirectory.sourceKind, path: rawDirectory.path, includeSubfolders,
  }, files, knownNasJpgFolder) : null, [files, includeSubfolders, knownNasJpgFolder, rawDirectory]);
  const localWorker = workers.find(({ workerId }) => workerId === BRIDGE_LOCAL_WORKER_ID);
  const workerChecking = connection === "idle";
  const currentPreview = checked?.input === (browserInput ?? input) ? checked : null;
  const transferJob = lastTransfer?.input === (browserInput ?? input) ? lastTransfer : null;
  const remoteTransfer = transferJob && "id" in transferJob ? transferJob : null;
  const sourceKind = rawDirectory?.sourceKind;
  const workerName = sourceKind === "nas" ? "Mac Studio" : "이 Mac";
  const unavailableWorker = (source: SourceKind) => {
    const worker = source === "local" ? localWorker : workerPresence;
    if (workerChecking) return (source === "local" ? "이 Mac" : "Mac Studio") + " Worker 연결 확인 중";
    return worker?.online === true ? null : source === "local" ? RAW_LOCAL_WORKER_OFFLINE : RAW_STUDIO_WORKER_OFFLINE;
  };
  const transferResult = transferJob?.result;
  const previewResult = currentPreview?.result;
  const moveCount = previewResult?.preview?.movable;
  const count = previewResult?.selected ?? transferResult?.selected ?? files.length;
  const folderName = target?.row?.local_label ?? target?.root?.name ?? rawDirectory?.label;
  const suggestedFolder = shootFolder(knownNasJpgFolder ?? target?.localPath ?? jpgFolderHint).replace(/^root-\d+\//u, "");
  const checkingRawFolderReason = "드롭한 RAW 폴더를 확인하고 있습니다.";
  const previewReason = checkingRawFolder ? checkingRawFolderReason
    : !files.length ? "Bridge에서 선택하거나 파일명을 입력해 주세요."
    : files.length > 10_000 ? "파일명을 10,000개 이하로 나눠 주세요."
    : !sourceKind ? "RAW 찾을 폴더를 선택해 주세요."
    : !output || output === "." || output === ".." || /[/\\]/u.test(output) ? "결과 폴더 이름만 입력해 주세요."
    : sourceKind === "browser" ? null : unavailableWorker(sourceKind);
  const busyReason = operation ? "RAW 작업을 처리하고 있습니다."
    : readingImage ? "이미지에서 파일명을 읽고 있습니다."
    : changingJpgFolder ? "참고 JPG 폴더를 확인하고 있습니다." : null;
  const needsPreview = "미리 확인으로 RAW 찾는 위치와 작업 대상을 확인해 주세요.";
  const copyReason = busyReason ?? previewReason
    ?? (!previewResult ? needsPreview
      : !previewResult.preview?.found && !previewResult.alreadyCopied ? "복사할 수 있는 RAW가 없습니다." : null);
  const moveReason = busyReason ?? previewReason
    ?? (browserInput && typeof browserInput.handle.removeEntry !== "function" ? "이 브라우저에서는 RAW 복사를 사용해 주세요."
      : !previewResult ? needsPreview
      : moveCount === undefined ? workerName + "의 Olivia Worker를 업데이트해 주세요."
        : moveCount === 0 ? "이동할 수 있는 RAW가 없습니다." : null);
  const sharedReason = copyReason === moveReason ? copyReason : null;
  const sharedReasonId = sharedReason ? transferReasonId : undefined;
  const previewDisabled = busyReason ?? previewReason;
  const openReason = !remoteTransfer?.result.outputDir ? "생성된 결과 폴더가 없습니다." : unavailableWorker(remoteTransfer.sourceKind);
  const progress = job?.progress ?? (localProgress ? {
    current: localProgress.processed, total: localProgress.total, message: localProgress.currentFile,
  } : null);
  const progressMessage = progress?.message ?? (operation === "preview" ? "JPG와 RAW 검색 위치를 확인 중"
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
      const jobWorkerName = payload.sourceKind === "local" ? "이 Mac" : "Mac Studio";
      throw new Error(message.includes("지원하지 않는 Worker action") ? jobWorkerName + "의 Olivia Worker를 업데이트해 주세요." : message);
    }
    return remoteJob;
  };

  const inspect = async (current: ActiveRequest, command?: BridgeChatTaskHandoff): Promise<RemoteChecked | null> => {
    if (!input) return null;
    setOperation("preview");
    if (!manual && chat?.count !== undefined && input.files.length !== chat.count) {
      throw new Error("확인한 뒤 JPG 장수가 바뀌었습니다. 채팅에서 대상을 다시 확인해 주세요.");
    }
    let payload = input;
    let next = await send({ ...payload, outputFolder: output, mode: "preview" }, current, command);
    if (current.cancel || next.status === "CANCELED") return null;
    if (target?.root && next.result?.duplicates) {
      const withTimes = await addDuplicateJpgTimes(payload, next.result.issues, target.root, current.scan.signal)
        .catch((cause: unknown) => {
          if (current.cancel) return payload;
          throw cause;
        });
      if (current.cancel) return null;
      if (withTimes !== payload) {
        payload = withTimes;
        next = await send({ ...payload, outputFolder: output, mode: "preview" }, current, command);
      }
    }
    if (current.cancel || next.status === "CANCELED") return null;
    if (!next.result?.preview) throw new Error("RAW 미리 확인 결과를 받지 못했습니다.");
    const prepared = { input, payload, result: next.result };
    setChecked(prepared);
    return prepared;
  };

  const run = async (mode: RawOperation["mode"], task = chat) => {
    const blocked = rawFolderRequest.current ? checkingRawFolderReason
      : active.current || imageRequest.current ? busyReason ?? "RAW 작업을 처리하고 있습니다."
      : mode === "open" ? openReason : mode === "move" ? moveReason : previewReason;
    if (blocked) {
      if (mode === "copy") reportBridgeChatJob(task, "error", rawMatchUnavailable(blocked));
      return;
    }
    const current: ActiveRequest = {
      cancel: false, scan: new AbortController(), browserMove: Boolean(browserInput && mode === "move"),
    };
    active.current = current;
    setConfirmMove(false);
    setOperation(mode);
    setJob(null);
    setLocalProgress(null);
    setError("");
    setNotice("");
    setCancelRequested(false);
    const command = mode === "copy" ? task : undefined;
    try {
      if (mode === "open") {
        if (!remoteTransfer) return;
        const opened = await send({ mode, copyJobId: remoteTransfer.id, sourceKind: remoteTransfer.sourceKind }, current);
        if (opened.status !== "COMPLETED") throw new Error("결과 폴더 열기가 취소되었습니다.");
        setNotice((remoteTransfer.sourceKind === "local" ? "이 Mac" : "Mac Studio") + "의 Finder에서 결과 폴더를 열었습니다.");
        return;
      }
      setTransferJob(null);
      reportBridgeChatJob(command, "running", "RAW 매칭 대상을 미리 확인하고 있습니다.", 0, count, undefined, () => void cancel());
      if (mode === "preview") {
        setChecked(null);
      }
      if (browserInput) {
        const { handle, referenceFolder, files, includeSubfolders, output } = browserInput;
        const signal = current.scan.signal;
        if (!manual && chat?.count !== undefined && files.length !== chat.count) {
          throw new Error("확인한 뒤 JPG 장수가 바뀌었습니다. 채팅에서 대상을 다시 확인해 주세요.");
        }
        await ensureLocalFolderPermission(handle, mode === "preview" ? "read" : "readwrite");
        signal.throwIfAborted();
        const checkedBrowser = currentPreview && "plan" in currentPreview ? currentPreview : null;
        if (mode === "move" && !checkedBrowser) throw new Error(needsPreview);
        const prepared = (mode === "preview" ? null : checkedBrowser) ?? {
          input: browserInput,
          ...await previewBrowserBridgeRawMatch(handle, files, includeSubfolders, output, signal,
            referenceFolder ? (path) => readStandaloneJpgCaptureTime(referenceFolder, path) : undefined),
        };
        signal.throwIfAborted();
        if (mode === "preview") {
          setChecked(prepared);
          return;
        }
        const result = await executeBrowserBridgeRawMatch(prepared.plan, mode, signal, setLocalProgress);
        setChecked(null);
        setTransferJob({ input: browserInput, mode, result });
        if (signal.aborted) {
          setNotice("남은 RAW 이동을 취소했습니다. 이동 완료 " + showCount(result.moved ?? 0));
        }
        reportBridgeChatJob(command, result.failed ? "error" : "done",
          "RAW 복사 완료 " + showCount(result.copied) + " · 이미 있음 " + showCount(result.alreadyCopied)
            + " · 오류 " + showCount(result.failed), result.selected, result.selected);
        return;
      }
      const prepared = (mode !== "preview" && currentPreview && "payload" in currentPreview ? currentPreview : null)
        ?? await inspect(current, command);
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
      setTransferJob({ input: prepared.input, id: next.id, mode, sourceKind: prepared.payload.sourceKind, result });
      reportBridgeChatJob(command, result.failed ? "error" : "done",
        ["선택 " + showCount(result.selected), verb + " 완료 " + showCount(transferred), "RAW 못 찾음 " + showCount(result.missing),
          "중복 " + showCount(result.duplicates), "이미 있음 " + showCount(result.alreadyCopied), "오류 " + showCount(result.failed)].join(" · "),
        result.selected, result.selected);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "RAW 작업을 완료하지 못했습니다.";
      if (mode !== "open") setChecked(null);
      if (browserInput && current.cancel) {
        setNotice("남은 RAW 작업을 취소했습니다.");
        reportBridgeChatJob(command, "cancelled", "RAW 매칭을 취소했습니다.");
      } else {
        setError(message);
        reportBridgeChatJob(command, "error", rawMatchUnavailable(message));
      }
    } finally {
      active.current = null;
      setOperation(null);
      setCancelRequested(false);
    }
  };

  const execute = (task = chat) => run("copy", task);
  useBridgeChatAutostart(chat, !operation && !previewReason && !manual, () => run("preview"));
  usePhotoToolRunCommand(async (task) => {
    if (transferJob && !transferJob.result.failed) {
      const verb = transferJob.mode === "move" ? "이동" : "복사";
      reportBridgeChatJob(task, "done", "현재 결과 폴더로 RAW " + verb + "를 이미 완료했습니다.");
      return;
    }
    await execute(task);
  });

  const resetVerification = () => {
    setChecked(null);
    setTransferJob(null);
    setConfirmMove(false);
    setError("");
    setNotice("");
  };
  const chooseRawFolder = () => {
    rawFolderRequest.current?.abort();
    rawFolderRequest.current = null;
    setCheckingRawFolder(false);
    setFolderError("");
    if (!pickerOpen) {
      setPickerWorker(rawDirectory?.sourceKind === "local" || !rawDirectory && workerPresence.online === false && localWorker?.online === true
        ? BRIDGE_LOCAL_WORKER_ID : undefined);
    }
    setPickerOpen(true);
  };
  const selectRawDirectory = (directory: RawSearchDirectory | BrowserRawDirectory) => {
    resetVerification();
    setRawDirectory(directory);
    setCheckingRawFolder(false);
    setFolderError("");
    setPickerOpen(false);
  };
  const dropRawFolder = async (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
    if (busyReason || active.current || imageRequest.current) return;
    rawFolderRequest.current?.abort();
    const request = new AbortController();
    rawFolderRequest.current = request;
    setFolderError("");
    setCheckingRawFolder(true);
    try {
      const folder = await readDroppedPhotoFolder(event.dataTransfer);
      request.signal.throwIfAborted();
      selectRawDirectory({ sourceKind: "browser", handle: folder, label: folder.name.normalize("NFC") });
    } catch (cause) {
      if (!request.signal.aborted) {
        setFolderError(cause instanceof Error && !(cause instanceof DOMException)
          ? cause.message : "드롭한 폴더를 읽지 못했습니다. 저장소 연결을 확인해 주세요.");
      }
    } finally {
      if (rawFolderRequest.current === request) {
        rawFolderRequest.current = null;
        setCheckingRawFolder(false);
      }
    }
  };
  const recognizeImage = async (file: File) => {
    if (active.current || imageRequest.current) return;
    const request = new AbortController();
    imageRequest.current = request;
    resetVerification();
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
  return <WorkPanel tone="light" className={panelClass}
    onDragOver={(event) => {
      if (event.defaultPrevented || !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = busyReason ? "none" : "copy";
    }} onDrop={(event) => void dropRawFolder(event)}>
  {children}
  <section className={styles.workspace} aria-labelledby="bridge-raw-match-title">
    <div className={styles.card}>
      <h2 id="bridge-raw-match-title"><Link2 size={18} aria-hidden="true" />{folderName ?? "RAW 매칭"}</h2>
      <div className={styles.settings}>
        <div>
          <h3>대상</h3>
          <p>{manual ? `입력한 파일명 ${names?.size.toLocaleString("ko-KR")}개`
            : targetLabel(target, chat) + " · " + showCount(count)}</p>
          <PhotoToolButton aria-expanded={manual} aria-controls={manual ? filenameId : undefined} disabled={Boolean(busyReason)} onClick={() => {
            setFilenameInput((current) => ({ ...current, active: !current.active }));
            resetVerification();
          }}>{manual ? "파일명 입력 닫기" : "파일명 직접 입력"}</PhotoToolButton>
          {files.length ? <details open={showFiles} onToggle={(event) => setShowFiles(event.currentTarget.open)}>
            <summary>대상 파일 목록 보기</summary>
            {showFiles ? <ul className={styles.files}>{files.map(({ name, relativePath }, index) => <li key={index}>{relativePath ?? name}</li>)}</ul> : null}
          </details> : null}
        </div>
        <div className={styles.rawLocation} data-raw-search-drop>
          <h3>RAW 찾는 위치</h3>
          <input aria-label="RAW 찾을 폴더" aria-busy={checkingRawFolder} readOnly
            value={rawDirectory?.label ?? ""} title={rawDirectory?.label}
            placeholder="폴더를 끌어 놓거나 선택해 주세요" />
          <PhotoToolButton aria-haspopup="dialog" disabled={Boolean(busyReason)} onClick={chooseRawFolder}>폴더 선택</PhotoToolButton>
          {folderError ? <p role="alert" className={styles.path}>{folderError}</p>
            : rawDirectory ? <p>{workerName}</p>
            : !checkingRawFolder && suggestedFolder ? <p className={styles.path}>제안 {suggestedFolder.normalize("NFC")}</p> : null}
          <label className={styles.scope}>
            <input type="checkbox" checked={includeSubfolders} disabled={Boolean(operation)} onChange={(event) => {
              setIncludeSubfolders(event.target.checked);
              resetVerification();
            }} />하위 폴더 포함
          </label>
        </div>
        <label className={styles.output}>
          <strong>결과 폴더</strong>
          <input value={outputFolder} disabled={Boolean(operation)} placeholder={BRIDGE_RAW_OUTPUT_FOLDER} onChange={(event) => {
            setOutputFolder(event.target.value);
            resetVerification();
          }} />
          <span>선택한 RAW 폴더 안에 저장</span>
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
            resetVerification();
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
          <p id={filenameId + "-help"}>파일명은 줄바꿈, 쉼표 또는 공백으로 구분하세요. 스크린샷도 끌어놓거나 붙여넣을 수 있습니다.</p>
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
      {result.preview?.files ? <>
        <MatchedFiles files={result.preview.files} alreadyCopied={false} />
        <MatchedFiles files={result.preview.files} alreadyCopied />
      </> : null}
      <MatchIssues issues={result.issues} />
      {transferJob ? <div className={styles.actions}>
        {remoteTransfer ? <PhotoToolButton disabledReason={busyReason ?? openReason} onClick={() => void run("open")}><FolderOpen size={15} />결과 폴더 열기</PhotoToolButton> : null}
        <PhotoToolButton variant="cancel" onClick={onReturn}>Bridge로</PhotoToolButton>
      </div> : null}
    </div> : null}
    {pickerOpen ? <PhotoSourcePicker sourceScope="raw-search" purpose="raw-match" rootLabel="사진 저장소"
      targetWorker={pickerWorker} onWorkerChange={setPickerWorker} onCancel={() => setPickerOpen(false)} onSelectRemote={(selection) => {
        if (!selection.workerPath) {
          setError("워커에서 RAW 폴더 경로를 받지 못했습니다. 폴더를 다시 골라 주세요.");
          setPickerOpen(false);
          return;
        }
        selectRawDirectory({ path: selection.workerPath, label: selection.displayPath, sourceKind: pickerWorker ? "local" : "nas" });
      }} /> : null}
    {confirmMove && !moveReason && moveCount ? <ConfirmDialog
      title={"RAW " + showCount(moveCount) + "을 이동할까요?"}
      description={(previewResult?.outputDir ?? output) + "에 저장한 파일을 검증한 뒤 기존 위치에서 RAW 원본을 제거합니다. 연결된 XMP도 결과 폴더에 복사됩니다."
        + (browserInput ? " 이미 복사된 RAW도 내용이 일치하면 이동합니다. 새로 복사한 파일의 수정 시각은 복사 시각으로 기록됩니다." : "")}
      confirmLabel="RAW 이동"
      onCancel={() => {
        setConfirmMove(false);
        moveButton.current?.focus();
      }}
      onConfirm={() => void run("move")}
    /> : null}
  </section>
  </WorkPanel>;
}
