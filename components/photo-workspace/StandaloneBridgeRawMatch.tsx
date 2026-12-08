"use client";

import { useRef, useState } from "react";
import { FolderOpen, Link2, ScanSearch } from "lucide-react";
import { PHOTO_TASK_JOBS_CHANGED } from "@/components/olivia-os/usePhotoTaskJobs";
import { bridgeChatSourceNames, bridgeChatTargetLabel } from "@/lib/photo-bridge/chatPhotoScope";
import { reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import type { BridgePhotoToolTarget } from "@/lib/photo-bridge/photoToolLink";
import { BRIDGE_LOCAL_WORKER_ID } from "@/lib/photo-bridge/rawCopyPayload";
import { prepareStandaloneRawCopy } from "@/lib/photo-bridge/standaloneRawCopy";
import type { RemoteJobProgress } from "@/lib/remote-jobs/progress";
import { useSharedPhotoWorkerStatus } from "@/lib/remote-jobs/useSharedPhotoWorkerStatus";
import {
  BRIDGE_RAW_CHECKED_ACTION, BRIDGE_RAW_OUTPUT_FOLDER,
  type BridgeRawCopyPayload, type BridgeRawCopyResult, type CheckedBridgeRawCopyPayload,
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

type RawOperation = CheckedBridgeRawCopyPayload | { mode: "open"; sourceKind: BridgeRawCopyPayload["sourceKind"]; copyJobId: string };
type Checked = { payload: BridgeRawCopyPayload; result: BridgeRawCopyResult };
type CopyJob = { id: string; result: BridgeRawCopyResult };
type ActiveRequest = { job?: Job; cancel: boolean };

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

const issueLabels = { missing: "RAW 못 찾음", duplicate: "중복", error: "오류" } as const;
function MatchIssues({ result }: { result: BridgeRawCopyResult }) {
  return Object.entries(issueLabels).map(([kind, label]) => {
    const items = result.issues.filter((entry) => entry.kind === kind);
    return items.length ? <details key={kind}>
      <summary>{label} {showCount(items.length)}</summary>
      <ul>{items.map(({ relativePath, fileName, detail }, index) => <li key={index} title={relativePath}>{fileName} · {detail}</li>)}</ul>
    </details> : null;
  });
}

export default function StandaloneBridgeRawMatch({ target, whole: initialWhole, pendingReason, chat, autoReady, onReturn }: {
  target: BridgePhotoToolTarget | null;
  whole: boolean;
  pendingReason?: string | null;
  chat?: BridgeChatTaskHandoff;
  autoReady: boolean;
  onReturn: () => void;
}) {
  const { workerPresence } = usePhotoStudioExecution();
  const { workers, state: connection } = useSharedPhotoWorkerStatus();
  const [whole, setWhole] = useState(initialWhole);
  const [outputFolder, setOutputFolder] = useState(BRIDGE_RAW_OUTPUT_FOLDER);
  const [showFiles, setShowFiles] = useState(false);
  const [operation, setOperation] = useState<RawOperation["mode"] | null>(null);
  const [checked, setChecked] = useState<Checked | null>(null);
  const [copyJob, setCopyJob] = useState<CopyJob | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const active = useRef<ActiveRequest | null>(null);

  const local = Boolean(target?.localPath);
  const workerName = local ? "이 Mac" : "Mac Studio";
  const online = local ? workers.find(({ workerId }) => workerId === BRIDGE_LOCAL_WORKER_ID)?.online : workerPresence.online;
  const path = target?.localPath || target?.nasPath;
  const copyResult = copyJob?.result;
  const previewResult = checked?.result;
  const count = previewResult?.selected ?? copyResult?.selected
    ?? (whole ? target?.row?.selection_state.fileCount : target?.row?.selected_files.length);
  const paths = checked?.payload.selectedJpgs.map(({ relativePath }) => relativePath) ?? (whole ? [] : target?.row?.selected_files ?? []);
  const folderName = path?.split("/").slice(-2).join(" / ") || target?.root?.name;
  const output = outputFolder.trim();
  const workerReason = online === true ? null
    : online === false || local && connection === "connected" && online === undefined
      ? workerName + "의 Olivia Worker를 연결해 주세요."
      : workerName + " Worker 연결 확인 중";
  const previewReason = pendingReason ?? (!path ? "작업 폴더를 먼저 선택해 주세요."
    : whole && local && !target?.root ? "이 Mac에서 작업 폴더 접근을 허용해 주세요."
    : !whole && !count ? "선택된 JPG가 없습니다."
    : !output ? "촬영 폴더 안의 결과 폴더 이름을 입력해 주세요."
    : workerReason);
  const busyReason = operation ? "RAW 작업을 처리하고 있습니다." : null;
  const copyReason = busyReason ?? previewReason
    ?? (!previewResult ? "미리 확인으로 RAW 찾는 위치와 복사 대상을 확인해 주세요."
      : !previewResult.preview?.found && !previewResult.alreadyCopied ? "복사할 수 있는 RAW가 없습니다." : null);
  const progress = job?.progress;
  const progressMessage = progress?.message ?? (operation === "preview" ? "RAW 찾는 위치를 확인 중" : "RAW 복사를 준비하고 있습니다.");
  usePhotoToolProgress("RAW 매칭", Boolean(operation && !chat), progress?.current ?? 0, progress?.total ?? count ?? 0, progressMessage);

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
    setCancelRequested(true);
    await cancelJob(current);
  };

  const send = async (payload: RawOperation, current: ActiveRequest, command?: BridgeChatTaskHandoff) => {
    const next = await readJob(await fetch("/api/remote-jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: BRIDGE_RAW_CHECKED_ACTION, payload, ...(local ? { target_worker: BRIDGE_LOCAL_WORKER_ID } : {}) }),
    }));
    let remoteJob = next;
    current.job = remoteJob;
    setJob(remoteJob);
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
      if (payload.mode !== "open" && remoteJob.progress) {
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
    const payload = await prepareStandaloneRawCopy({
      selection: target?.row ?? null, root: target?.root ?? null, localPath: target?.localPath, nasPath: target?.nasPath, whole,
    });
    if (current.cancel) return null;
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
    if (active.current || (mode === "open" ? !copyJob || workerReason : previewReason)) return;
    const current: ActiveRequest = { cancel: false };
    active.current = current;
    setOperation(mode);
    setJob(null);
    setError("");
    setNotice("");
    setCancelRequested(false);
    const command = mode === "copy" ? task : undefined;
    try {
      if (mode === "open" && copyJob) {
        const opened = await send({ mode, copyJobId: copyJob.id, sourceKind: local ? "local" : "nas" }, current);
        if (opened.status !== "COMPLETED") throw new Error("결과 폴더 열기가 취소되었습니다.");
        setNotice(workerName + "의 Finder에서 결과 폴더를 열었습니다.");
        return;
      }
      setCopyJob(null);
      reportBridgeChatJob(command, "running", "RAW 매칭 대상을 미리 확인하고 있습니다.", 0, count, undefined, () => void cancel());
      if (mode === "preview") setChecked(null);
      const prepared = (mode === "copy" ? checked : null) ?? await inspect(current, command);
      if (!prepared || current.cancel) {
        setNotice("RAW 작업을 취소했습니다.");
        reportBridgeChatJob(command, "cancelled", "RAW 매칭을 취소했습니다.");
        return;
      }
      if (mode === "preview") return;
      if (!prepared.result.preview?.key || !prepared.result.preview.found && !prepared.result.alreadyCopied) {
        reportBridgeChatJob(command, "error", "복사할 수 있는 RAW가 없습니다. 미리 확인 결과를 확인해 주세요.");
        return;
      }
      current.job = undefined;
      setOperation("copy");
      setJob(null);
      const next = await send({ ...prepared.payload, mode: "copy", outputFolder: output, previewKey: prepared.result.preview.key }, current, command);
      setChecked(null);
      const result = next.result;
      if (next.status === "CANCELED") {
        const message = "남은 RAW 복사를 취소했습니다." + (result ? " 복사 완료 " + showCount(result.copied) : "");
        setNotice(message);
        reportBridgeChatJob(command, "cancelled", message);
        return;
      }
      if (!result) throw new Error("RAW 복사 결과를 확인하지 못했습니다.");
      setCopyJob({ id: next.id, result });
      reportBridgeChatJob(command, result.failed ? "error" : "done",
        ["선택 " + showCount(result.selected), "복사 완료 " + showCount(result.copied), "RAW 못 찾음 " + showCount(result.missing),
          "중복 " + showCount(result.duplicates), "이미 있음 " + showCount(result.alreadyCopied), "오류 " + showCount(result.failed)].join(" · "),
        result.selected, result.selected);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "RAW 작업을 완료하지 못했습니다.";
      if (mode !== "open") setChecked(null);
      setError(message);
      reportBridgeChatJob(command, "error", message);
    } finally {
      active.current = null;
      setOperation(null);
      setCancelRequested(false);
    }
  };

  const execute = (task = chat) => run("copy", task);
  useBridgeChatAutostart(chat, autoReady && !previewReason && !operation, execute);
  usePhotoToolRunCommand(async (task) => {
    if (copyJob && !copyJob.result.failed) {
      reportBridgeChatJob(task, "done", "현재 결과 폴더에 RAW 복사를 이미 완료했습니다.");
      return;
    }
    if (copyReason) return copyReason;
    await execute(task);
  });

  const changeTarget = () => {
    setChecked(null);
    setCopyJob(null);
    setError("");
    setNotice("");
  };
  const result = copyResult ?? previewResult;
  return <section className={styles.workspace} aria-labelledby="bridge-raw-match-title">
    <div className={styles.card}>
      <h2 id="bridge-raw-match-title"><Link2 size={18} aria-hidden="true" />{folderName ?? "RAW 매칭"}</h2>
      <div className={styles.settings}>
        <div>
          <h3>대상</h3>
          <p>{targetLabel(target, whole, chat)} · {count === undefined ? "미리 확인에서 장수 확인" : showCount(count)}</p>
          {!chat && (local && target?.root || target?.nasPath) ? <label className={styles.scope}>
            <input type="checkbox" checked={whole} disabled={Boolean(operation)} onChange={(event) => {
              setWhole(event.target.checked);
              changeTarget();
            }} />폴더 전체 JPG
          </label> : null}
          {paths.length ? <details open={showFiles} onToggle={(event) => setShowFiles(event.currentTarget.open)}>
            <summary>대상 파일 목록 보기</summary>
            {showFiles ? <ul className={styles.files}>{paths.map((name) => <li key={name}>{name}</li>)}</ul> : null}
          </details> : null}
        </div>
        <div>
          <h3>RAW 찾는 위치</h3>
          <p>각 JPG의 바로 위 폴더 → 촬영 폴더 전체</p>
          <p>파일명과 촬영시각이 일치하는 RAW를 복사합니다.</p>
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
      <div className={styles.actions}>
        <PhotoToolButton disabledReason={busyReason ?? previewReason} onClick={() => void run("preview")}><ScanSearch size={15} />미리 확인</PhotoToolButton>
        <PhotoToolButton variant="primary" disabledReason={copyReason} onClick={() => void execute()}>RAW 복사 실행</PhotoToolButton>
        {operation && operation !== "open" ? <PhotoToolButton variant="cancel" disabledReason={cancelRequested ? "취소 요청을 처리하고 있습니다." : null} onClick={() => void cancel()}>취소</PhotoToolButton> : null}
      </div>
    </div>
    {operation && operation !== "open" ? <div className={styles.card}>
      <RawMatchProgress message={progressMessage} current={progress?.current ?? 0} total={progress?.total ?? count ?? 0} />
    </div> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {result ? <div className={styles.card}>
      <h3>{copyResult ? "RAW 복사 결과" : "미리 확인 결과"} · 선택 {showCount(result.selected)}</h3>
      <RawMatchCounts counts={[
        copyResult ? { label: "복사 완료", value: result.copied } : { label: "찾음", value: result.preview?.found ?? 0 },
        { label: "못 찾음", value: result.missing },
        { label: "중복", value: result.duplicates },
        { label: "이미 있음", value: result.alreadyCopied },
        ...(result.failed ? [{ label: "오류", value: result.failed, color: "var(--tool-run)" }] : []),
      ]} />
      {result.outputDir ? <p className={styles.path}>{result.outputDir}</p> : null}
      <MatchIssues result={result} />
      {copyJob ? <div className={styles.actions}>
        <PhotoToolButton disabledReason={busyReason ?? (!result.outputDir ? "생성된 결과 폴더가 없습니다." : workerReason)} onClick={() => void run("open")}><FolderOpen size={15} />결과 폴더 열기</PhotoToolButton>
        <PhotoToolButton variant="cancel" onClick={onReturn}>Bridge로</PhotoToolButton>
      </div> : null}
    </div> : null}
  </section>;
}
