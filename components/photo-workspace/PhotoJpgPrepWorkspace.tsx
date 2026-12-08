"use client";

import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import { reportBridgeChatJob, trackBridgeChatProject } from "@/lib/photo-bridge/chatPhotoJob";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, FolderInput, FolderOpen, Loader2, Square, TriangleAlert } from "lucide-react";
import PhotoSourcePicker from "@/components/photo-classifier/PhotoSourcePicker";
import { JPG_INTEGRATED_DIRECTORY } from "@/lib/photo-classifier/node/storageLayout";
import {
  buildJpgPrepPlan,
  isJpgIntegratedRoot,
  jpgPrepStats,
  movePlannedJpg,
  type JpgPrepPlan as PrepPlan,
  type JpgPrepPlanRow as PlanRow,
} from "@/lib/photo-workspace/jpgPrep";
import { usePhotoFolderPicker } from "@/lib/photo/useFolderPicker";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";
import { usePhotoStudioExecution } from "./PhotoStudioExecutionContext";
import type { PhotoToolCommandSlot } from "@/lib/photo-bridge/openPhotoTool";
import { queryBridgeFolderTrailPermission } from "@/lib/photo-bridge/recentFolder";
import { usePhotoToolProgress } from "./usePhotoToolProgress";
import { PhotoToolButton } from "./PhotoToolTheme";
import { JpgPrepFirstRound, type FirstRoundJpgTarget } from "./JpgPrepFirstRound";
import styles from "./WorkspaceSurface.module.css";

type Phase = "idle" | "scanning" | "ready" | "running" | "stopped" | "done" | "failed";
type RunProgress = {
  processed: number;
  total: number;
  currentName: string;
  moved: number;
  skipped: number;
  conflicts: number;
};

type RemotePrep = { id: string; selection: RemoteNasSelection };

const RESULT_ROW_LIMIT = 40;
const LOCAL_MOVE_CONCURRENCY = 3;

function Stat({ label, value, tone }: { label: string; value: number; tone?: "skip" | "danger" }) {
  return (
    <div className={`${styles.stat} ${tone === "skip" ? styles.statSkip : tone === "danger" ? styles.statDanger : ""}`}>
      <small>{label}</small><strong>{value.toLocaleString("ko-KR")}</strong>
    </div>
  );
}

export default function PhotoJpgPrepWorkspace({ onOpenPhotoSelect, bridgeEmbedded = false, initialRemoteSelection, previewOnOpen, autoRunFolderKey, chat, onPrepared, chatCommandRef, localFolderPath }: {
  onOpenPhotoSelect: () => void;
  bridgeEmbedded?: boolean;
  initialRemoteSelection?: RemoteNasSelection;
  previewOnOpen?: boolean;
  autoRunFolderKey?: string;
  chatCommandRef?: PhotoToolCommandSlot;
  localFolderPath?: string;
  chat?: BridgeChatTaskHandoff;
  onPrepared?: (result: PrepPlan) => void;
}) {
  const { executionMode, currentLocalFolder, setCurrentLocalFolder } = usePhotoStudioExecution();
  const remote = executionMode === "REMOTE_WORKER";
  const { supported, pick, error: pickerError } = usePhotoFolderPicker();
  const [root, setRoot] = useState<FileSystemDirectoryHandle | null>(currentLocalFolder);
  const [remoteSelection, setRemoteSelection] = useState<RemoteNasSelection | null>(initialRemoteSelection ?? null);
  const [remotePickerOpen, setRemotePickerOpen] = useState(false);
  const [includeSubdirectories, setIncludeSubdirectories] = useState(true);
  const [preserveStructure, setPreserveStructure] = useState(false);
  const [remotePrep, setRemotePrep] = useState<RemotePrep | null>(() => chat?.jpgPrepProjectId && initialRemoteSelection
    ? { id: chat.jpgPrepProjectId, selection: initialRemoteSelection } : null);
  const [phase, setPhase] = useState<Phase>(remotePrep ? "running" : "idle");
  const [message, setMessage] = useState(remotePrep ? "Mac Studio에서 JPG 정리 완료를 기다리고 있습니다." : bridgeEmbedded
    ? "현재 작업 폴더를 미리보기로 확인한 뒤 JPG정리를 실행하세요."
    : "폴더를 선택한 뒤 미리보기로 JPG와 RAW를 확인하세요.");
  const [plan, setPlan] = useState<PrepPlan | null>(null);
  const [destination, setDestination] = useState<FileSystemDirectoryHandle | null>(null);
  const [existingJpg, setExistingJpg] = useState<{ root: FileSystemDirectoryHandle; directory: FileSystemDirectoryHandle }>();
  const [completedRemote, setCompletedRemote] = useState<RemoteNasSelection | null>(null);
  const [firstRoundOpen, setFirstRoundOpen] = useState(false);
  const [runProgress, setRunProgress] = useState<RunProgress | null>(null);
  const stopRequestedRef = useRef(false);
  const commandBusy = useRef(false);

  useEffect(() => {
    if (!root && currentLocalFolder) setRoot(currentLocalFolder);
  }, [currentLocalFolder, root]);

  useEffect(() => {
    if (!remotePrep) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch("/api/photo-storage/projects?projectId=" + encodeURIComponent(remotePrep.id), {
          cache: "no-store", signal: controller.signal,
        });
        const body = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 404) {
          setPhase("failed");
          setMessage(body?.error ?? "JPG 정리 작업을 찾지 못했습니다.");
          setRemotePrep(null);
          return;
        }
        if (!response.ok || !body?.project) throw new Error("JPG 정리 상태를 다시 확인하고 있습니다.");
        const { status, merge_error: mergeError, job } = body.project;
        if (status === "MERGE_COMPLETED") {
          setPhase("done");
          setMessage("JPG정리가 끝났습니다.");
          setCompletedRemote(remotePrep.selection);
          setFirstRoundOpen(true);
          setRemotePrep(null);
          return;
        }
        if (/^(?:CLASSIFY_|COPY_)/u.test(status)) {
          setPhase("done");
          setMessage("JPG정리가 끝났습니다. 촬영 건의 분류 작업 상태를 확인해 주세요.");
          setRemotePrep(null);
          return;
        }
        if (["MERGE_FAILED", "ERROR", "REVIEW_REQUIRED"].includes(status)) {
          setPhase("failed");
          setMessage(mergeError ?? "Mac Studio에서 JPG 정리를 마치지 못했습니다.");
          setRemotePrep(null);
          return;
        }
        setMessage(job?.progress?.message || "Mac Studio에서 JPG 정리 완료를 기다리고 있습니다.");
      } catch {
        if (controller.signal.aborted) return;
        setMessage("Mac Studio의 JPG 정리 상태를 다시 확인하고 있습니다.");
      }
      retry = setTimeout(poll, 2_500);
    };
    void poll();
    return () => { controller.abort(); clearTimeout(retry); };
  }, [remotePrep]);

  const stats = useMemo(() => jpgPrepStats(plan), [plan]);
  const visibleRows = useMemo(() => {
    const rows = plan?.rows ?? [];
    return [...rows]
      .sort((left, right) => Number(right.status === "conflict") - Number(left.status === "conflict"))
      .slice(0, RESULT_ROW_LIMIT);
  }, [plan]);
  const hiddenRowCount = Math.max(0, (plan?.rows.length ?? 0) - visibleRows.length);
  const selectedName = remote ? remoteSelection?.displayPath : root?.name;
  const knownPath = localFolderPath?.normalize("NFC").split("/");
  const localFolderNames = knownPath?.at(-1) === root?.name.normalize("NFC") ? knownPath : undefined;
  const parentFolderName = localFolderNames?.at(-2);
  const alreadyPrepared = Boolean(root && (isJpgIntegratedRoot(root.name) || localFolderNames?.some(isJpgIntegratedRoot)));
  const busy = phase === "scanning" || phase === "running";
  useEffect(() => {
    if (!root || remote || alreadyPrepared || destination || onPrepared) return;
    let active = true;
    void root.getDirectoryHandle(JPG_INTEGRATED_DIRECTORY).then((directory) => {
      if (active) setExistingJpg({ root, directory });
    }).catch(() => undefined);
    return () => { active = false; };
  }, [alreadyPrepared, destination, onPrepared, remote, root]);

  const localJpg = destination ?? (existingJpg?.root === root ? existingJpg.directory : null);
  const firstRoundTarget: FirstRoundJpgTarget | null = busy || onPrepared ? null
    : remote ? completedRemote && { kind: "nas", path: completedRemote.path, label: completedRemote.displayPath }
    : root && localJpg ? { kind: "local", jpgFolder: localJpg, label: root.name } : null;
  const showRunProgress = !remote && runProgress !== null && (phase === "running" || phase === "failed");
  const runPercent = runProgress && runProgress.total > 0
    ? Math.min(100, Math.round((runProgress.processed / runProgress.total) * 100))
    : 0;
  usePhotoToolProgress("JPG 정리", !chat && !remote && !commandBusy.current && phase === "running", runProgress?.processed ?? 0, runProgress?.total ?? 0, runProgress?.currentName);

  useEffect(() => {
    if (!chat || remote) return;
    if (phase === "running") reportBridgeChatJob(chat, "running", runProgress?.currentName || message, runProgress?.processed, runProgress?.total, stopRequestedRef);
    if (phase === "done" && !onPrepared || phase === "failed" || phase === "stopped") reportBridgeChatJob(chat,
      phase === "done" ? "done" : phase === "stopped" ? "cancelled" : "error",
      phase === "done" && runProgress ? `JPG 정리 ${runProgress.moved}장 · 이미 정리됨 ${runProgress.skipped}장` : message,
      runProgress?.processed, runProgress?.total);
  }, [chat, message, onPrepared, phase, remote, runProgress]);

  const chooseFolder = useCallback(async () => {
    if (remote) {
      setRemotePickerOpen(true);
      return;
    }
    const picked = await pick("readwrite");
    if (!picked) return;
    setRoot(picked);
    setCurrentLocalFolder(picked);
    setPlan(null);
    setDestination(null);
    setFirstRoundOpen(false);
    setRunProgress(null);
    if (isJpgIntegratedRoot(picked.name)) {
      setPhase("failed");
      setMessage("이미 정리된 폴더입니다. 촬영 폴더를 선택하세요.");
    } else {
      setPhase("idle");
      setMessage("미리보기를 눌러 옮길 JPG와 그대로 둘 RAW를 확인하세요.");
    }
  }, [pick, remote, setCurrentLocalFolder]);

  const preview = useCallback(async () => {
    if (remote) {
      if (!remoteSelection) return;
      setPlan(null);
      setRunProgress(null);
      setPhase("ready");
      setMessage("Mac Studio는 실행할 때 JPG·RAW를 확인하고 상위 두 폴더 이름으로 JPG를 묶습니다.");
      return "폴더를 확인했습니다. 계속하려면 [JPG정리 실행]을 누르세요.";
    }
    if (!root) return;
    if (alreadyPrepared) {
      setPhase("failed");
      setMessage("이미 정리된 폴더입니다. 촬영 폴더를 선택하세요.");
      return "이미 정리된 폴더입니다. 촬영 폴더를 선택하세요.";
    }
    setPhase("scanning");
    setMessage("폴더를 훑어 JPG·RAW와 충돌을 확인하는 중입니다.");
    try {
      const nextPlan = await buildJpgPrepPlan(root, { includeSubdirectories, preserveStructure, parentFolderName });
      setPlan(nextPlan);
      setRunProgress(null);
      setPhase("ready");
      setMessage([
        `JPG ${nextPlan.rows.length.toLocaleString("ko-KR")}개를 확인했습니다. RAW ${nextPlan.rawUntouched.toLocaleString("ko-KR")}개는 그대로 둡니다.`,
        nextPlan.hiddenExcluded > 0 ? `맥 숨김파일 ${nextPlan.hiddenExcluded.toLocaleString("ko-KR")}개는 제외했습니다.` : null,
      ].filter(Boolean).join("\n"));
      return nextPlan.rows.length
        ? `JPG ${nextPlan.rows.length.toLocaleString("ko-KR")}장을 확인했습니다. 결과를 확인한 뒤 [JPG정리 실행]을 누르세요.`
        : "정리할 JPG가 없습니다.";
    } catch (error) {
      setPhase("failed");
      setMessage(error instanceof Error ? error.message : "폴더를 확인하지 못했습니다.");
      return "미리보기에 실패했습니다. 작업 창에서 폴더와 접근 권한을 확인해 주세요.";
    }
  }, [alreadyPrepared, includeSubdirectories, parentFolderName, preserveStructure, remote, remoteSelection, root]);

  const previewStarted = useRef(false);
  useEffect(() => {
    if (!previewOnOpen || phase !== "idle" || previewStarted.current || (!root && !remoteSelection)) return;
    previewStarted.current = true;
    void preview();
  }, [phase, preview, previewOnOpen, remoteSelection, root]);

  const run = useCallback(async (commandTask: BridgeChatTaskHandoff | undefined = chat) => {
    if (remote) {
      if (!remoteSelection) return;
      setRunProgress(null);
      setPhase("running");
      setMessage("Mac Studio에 JPG정리를 요청하는 중입니다.");
      reportBridgeChatJob(commandTask, "running", "Mac Studio에 JPG 정리를 요청하는 중입니다.");
      try {
        const response = await fetch("/api/photo-operations/source-prep", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ folderName: remoteSelection.path }),
        });
        const body: unknown = await response.json().catch(() => null);
        const record = body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : {};
        if (!response.ok || record.ok !== true) throw new Error(typeof record.error === "string" ? record.error : "Mac Studio JPG정리를 시작하지 못했습니다.");
        const project = record.project as { id?: string; sourceRelativePath?: string } | undefined;
        if (!project?.id) throw new Error("Mac Studio JPG 정리 작업을 찾지 못했습니다.");
        if (commandTask) trackBridgeChatProject(commandTask.id, project.id);
        setCompletedRemote(null);
        setFirstRoundOpen(false);
        setRemotePrep({ id: project.id, selection: { ...remoteSelection, path: project.sourceRelativePath ?? remoteSelection.path } });
        setMessage("Mac Studio에서 JPG 정리 완료를 기다리고 있습니다.");
      } catch (error) {
        setPhase("failed");
        const detail = error instanceof Error ? error.message : "Mac Studio JPG정리를 시작하지 못했습니다.";
        setMessage(detail);
        reportBridgeChatJob(commandTask, "error", detail);
      }
      return;
    }

    if (!root || !plan) return;
    if (chat && !onPrepared && (chat.count !== undefined && plan.rows.length !== chat.count || !chat.confirmWhole && plan.rows.length >= 500)) {
      setPhase("failed");
      setMessage("확인한 뒤 폴더의 사진 수가 바뀌었습니다. 채팅에서 작업을 다시 요청해 주세요.");
      return;
    }
    if (alreadyPrepared) {
      setPhase("failed");
      setMessage("이미 정리된 폴더입니다. 촬영 폴더를 선택하세요.");
      return;
    }
    stopRequestedRef.current = false;
    setPhase("running");
    setMessage("JPG만 JPG전체로 옮기는 중입니다. RAW는 건드리지 않습니다.");
    const total = plan.rows.length;
    const progressSnapshot: RunProgress = { processed: 0, total, currentName: "", moved: 0, skipped: 0, conflicts: 0 };
    let lastPaintedAt = 0;
    setRunProgress(progressSnapshot);
    reportBridgeChatJob(commandTask, "running", "JPG 정리 중", 0, total, stopRequestedRef);

    const paintProgress = (force = false) => {
      const now = Date.now();
      const finalUpdate = progressSnapshot.processed >= progressSnapshot.total;
      const batchUpdate = progressSnapshot.processed > 0 && progressSnapshot.processed % 20 === 0;
      if (!force && !finalUpdate && !batchUpdate && now - lastPaintedAt < 120) return;
      lastPaintedAt = now;
      setRunProgress({ ...progressSnapshot });
      reportBridgeChatJob(commandTask, "running", progressSnapshot.currentName, progressSnapshot.processed, total, stopRequestedRef);
    };

    try {
      const completedRows = [...plan.rows];
      const pendingMoves: Array<{ index: number; row: PlanRow }> = [];
      for (const [index, row] of plan.rows.entries()) {
        if (row.status === "move") {
          pendingMoves.push({ index, row });
          continue;
        }
        if (row.status === "conflict") progressSnapshot.conflicts += 1;
        else progressSnapshot.skipped += 1;
        progressSnapshot.processed += 1;
      }

      let moveCursor = 0;
      const moveNext = async () => {
        while (!stopRequestedRef.current && moveCursor < pendingMoves.length) {
          const entry = pendingMoves[moveCursor];
          moveCursor += 1;
          progressSnapshot.currentName = entry.row.name;
          try {
            await movePlannedJpg(root, entry.row);
            progressSnapshot.moved += 1;
            completedRows[entry.index] = { ...entry.row, status: "moved", reason: "JPG전체로 옮겼습니다." };
          } catch (error) {
            progressSnapshot.conflicts += 1;
            completedRows[entry.index] = { ...entry.row, status: "conflict", reason: error instanceof Error ? error.message : "옮기지 못했습니다." };
          }
          progressSnapshot.processed += 1;
          paintProgress();
        }
      };
      await Promise.all(Array.from(
        { length: Math.min(LOCAL_MOVE_CONCURRENCY, pendingMoves.length) },
        () => moveNext(),
      ));

      paintProgress(true);
      const resultPlan = { rows: completedRows, rawUntouched: plan.rawUntouched, hiddenExcluded: plan.hiddenExcluded };
      setPlan(resultPlan);

      if (stopRequestedRef.current) {
        setPhase("stopped");
        const detail = `중지했습니다. ${total.toLocaleString("ko-KR")}개 중 ${progressSnapshot.moved.toLocaleString("ko-KR")}개를 옮겼습니다. 다시 실행하면 남은 것만 이어서 합니다.`;
        setMessage(detail);
        reportBridgeChatJob(commandTask, "cancelled", detail, progressSnapshot.processed, total);
        return;
      }

      const resultDirectory = await root.getDirectoryHandle(JPG_INTEGRATED_DIRECTORY, { create: true });
      setDestination(resultDirectory);
      setCurrentLocalFolder(resultDirectory);
      const failures = completedRows.filter((row) => row.status === "conflict").length;
      setPhase(failures ? "failed" : "done");
      if (!failures && !onPrepared) setFirstRoundOpen(true);
      reportBridgeChatJob(commandTask, failures ? "error" : "done",
        `JPG 정리 ${progressSnapshot.moved}장 · 이미 정리됨 ${progressSnapshot.skipped}장${failures ? ` · 충돌 ${failures}장` : ""}`,
        progressSnapshot.processed, total);
      if (!failures) onPrepared?.(resultPlan);
      setMessage([
        failures
          ? `${progressSnapshot.moved.toLocaleString("ko-KR")}개를 옮겼고 ${failures.toLocaleString("ko-KR")}개는 충돌로 남겼습니다.`
          : `JPG정리가 끝났습니다. RAW ${plan.rawUntouched.toLocaleString("ko-KR")}개는 원래 자리에 그대로 있습니다.`,
        plan.hiddenExcluded > 0 ? `맥 숨김파일 ${plan.hiddenExcluded.toLocaleString("ko-KR")}개는 제외했습니다.` : null,
      ].filter(Boolean).join("\n"));
    } catch (error) {
      setPhase("failed");
      const detail = error instanceof Error ? error.message : "JPG정리를 완료하지 못했습니다.";
      setMessage(detail);
      reportBridgeChatJob(commandTask, "error", detail, progressSnapshot.processed, total);
    }
  }, [alreadyPrepared, chat, onPrepared, plan, remote, remoteSelection, root, setCurrentLocalFolder]);

  useEffect(() => {
    if (!chatCommandRef) return;
    chatCommandRef.current = async (command, isCurrent, commandTask) => {
      if (busy || commandBusy.current) return "열린 작업 창에서 JPG를 처리하고 있습니다.";
      if (remote ? !remoteSelection : !root) return "작업 창에서 폴더를 열어 주세요.";
      commandBusy.current = true;
      if (command === "preview" || phase !== "ready" || !remote && !plan) {
        try { return await preview(); }
        finally { commandBusy.current = false; }
      }
      if (root && await queryBridgeFolderTrailPermission([{ name: root.name, handle: root }], "readwrite").catch(() => "denied") !== "granted") {
        commandBusy.current = false;
        return "작업 창에서 [폴더 접근 허용]을 누른 뒤 다시 실행해 주세요.";
      }
      if (!isCurrent()) {
        commandBusy.current = false;
        return "작업 폴더가 바뀌었습니다. 폴더를 확인한 뒤 다시 요청해 주세요.";
      }
      if (!remote && !plan?.rows.some((row) => row.status === "move")) {
        commandBusy.current = false;
        return "옮길 JPG가 없습니다. 작업 창에서 미리보기 결과를 확인해 주세요.";
      }
      void run(commandTask).finally(() => { commandBusy.current = false; });
      return undefined;
    };
    chatCommandRef.ready?.();
    return () => { chatCommandRef.current = null; };
  }, [busy, chatCommandRef, phase, plan, preview, remote, remoteSelection, root, run]);

  const autoRunStarted = useRef(false);
  useEffect(() => {
    if (!autoRunFolderKey || autoRunStarted.current || phase !== "ready" || !plan) return;
    autoRunStarted.current = true;
    if (!navigator.locks) {
      void run();
      return;
    }
    void navigator.locks.request(`bridge-jpg-prep:${autoRunFolderKey}`, { ifAvailable: true }, async (lock) => {
      if (lock) await run();
      else setMessage("같은 폴더의 JPG 정리가 진행 중입니다.");
    }).catch(() => { setMessage("JPG 정리를 자동 실행하지 못했습니다. 아래 버튼에서 다시 실행해 주세요."); });
  }, [autoRunFolderKey, phase, plan, run]);

  return (
    <section className={styles.surface}>
      <header className={styles.header}>
        <span className={styles.headerIcon}><FolderInput size={19} aria-hidden="true" /></span>
        <span><h2>JPG정리</h2><p>RAW는 그대로 두고 JPG만 모읍니다</p></span>
        <span className={styles.folder}>현재 작업 폴더: <strong>{selectedName ?? "선택 안 됨"}</strong></span>
      </header>

      <div className={styles.layout}>
        <div className={styles.controls}>
          <section className={styles.section}>
            <h3 className={styles.stepTitle}><span className={styles.stepNumber}>1</span> {bridgeEmbedded ? "현재 작업 폴더" : "폴더 선택"}</h3>
            <p className={styles.sectionDescription}>{bridgeEmbedded ? "이 창에 표시된 촬영 폴더를 사용합니다." : "RAW와 JPG가 섞여 있는 촬영 폴더 하나를 선택합니다."}</p>
            <div className={styles.folderSelection}>
              <span><FolderOpen size={16} aria-hidden="true" />{selectedName ?? "폴더가 선택되지 않았습니다."}</span>
              {!bridgeEmbedded ? <PhotoToolButton onClick={() => void chooseFolder()} disabledReason={busy ? "JPG 작업을 처리하고 있습니다." : !remote && !supported ? "폴더 선택을 지원하는 브라우저에서 열어 주세요." : null}>
                {selectedName ? "폴더 바꾸기" : "폴더 선택"}
              </PhotoToolButton> : null}
            </div>
            {pickerError ? <p className={styles.inlineError}>{pickerError}</p> : null}
          </section>

          <section className={styles.section}>
            <h3 className={styles.stepTitle}><span className={styles.stepNumber}>2</span> 옵션</h3>
            <label className={styles.checkRow}>
              <input type="checkbox" checked={includeSubdirectories} onChange={(event) => { setIncludeSubdirectories(event.target.checked); setPlan(null); }} disabled={remote || busy} />
              <span><strong>하위 폴더까지 모두 처리</strong><small>최대 5단계까지 확인합니다.</small></span>
            </label>
            <label className={styles.checkRow}>
              <input type="checkbox" checked={!preserveStructure} onChange={(event) => { setPreserveStructure(!event.target.checked); setPlan(null); }} disabled={remote || busy} />
              <span><strong>상위 두 폴더 이름으로 묶기</strong><small>예: JPG전체/촬영폴더_카메라폴더_JPG</small></span>
            </label>
            {remote ? <p className={styles.sectionDescription}>Mac Studio는 하위 폴더를 포함하고 같은 이름 규칙을 적용합니다.</p> : null}
          </section>
        </div>

        <aside className={styles.preview}>
          <div className={styles.previewHeading}><h3>3. 결과</h3><span>{plan?.rows.length ?? 0}개 확인</span></div>
          {showRunProgress && runProgress ? (
            <div className={`${styles.runProgressPanel} ${phase === "failed" ? styles.runProgressFailed : ""}`}>
              <strong>{phase === "failed" ? "JPG정리 중 오류" : "JPG정리 중"}</strong>
              <div className={styles.runProgressBar} role="progressbar" aria-label="JPG정리 진행률" aria-valuemin={0} aria-valuemax={100} aria-valuenow={runPercent}>
                <i style={{ width: `${runPercent}%` }} />
              </div>
              <div className={styles.runProgressCount}><b>{runPercent}%</b><span>{runProgress.processed.toLocaleString("ko-KR")} / {runProgress.total.toLocaleString("ko-KR")}</span></div>
              <p title={runProgress.currentName}>{runProgress.currentName || "파일을 준비하는 중입니다."}</p>
              <div className={styles.runProgressStats}>
                <span>옮김 {runProgress.moved.toLocaleString("ko-KR")}</span>
                <span>건너뜀 {runProgress.skipped.toLocaleString("ko-KR")}</span>
                <span>충돌 {runProgress.conflicts.toLocaleString("ko-KR")}</span>
              </div>
              {phase === "running" && !remote ? <PhotoToolButton variant="cancel" onClick={() => { stopRequestedRef.current = true; }}><Square size={11} fill="currentColor" />중지</PhotoToolButton> : null}
              {phase === "failed" ? <div className={`${styles.message} ${styles.messageError}`}><TriangleAlert size={15} aria-hidden="true" /><span>{message}</span></div> : null}
            </div>
          ) : (
            <>
              <div className={styles.stats}>
                <Stat label={phase === "done" || phase === "failed" || phase === "stopped" ? "옮김" : "옮길 JPG"} value={phase === "stopped" ? (runProgress?.moved ?? 0) : stats.moved} />
                <Stat label="건너뜀" value={stats.skipped} tone="skip" />
                <Stat label="RAW 그대로" value={stats.rawUntouched} />
                <Stat label="충돌" value={stats.conflicts} tone="danger" />
              </div>
              <div className={styles.resultTable} role="region" aria-label="JPG정리 결과">
                <div className={styles.resultTableHeader}><span>파일명</span><span>옮긴 곳</span><span>상태</span></div>
                {(plan?.rows.length ?? 0) > 0 ? visibleRows.map((row, index) => (
                  <div className={styles.resultTableRow} key={`${row.destinationPath}-${index}`}>
                    <span title={row.name}>{row.name}</span>
                    <span title={row.destinationPath}>{row.destinationPath}</span>
                    <span data-status={row.status}>{row.status === "move" ? "옮김 예정" : row.status === "moved" ? "완료" : row.status === "skip" ? "건너뜀" : "충돌"}</span>
                  </div>
                )) : <p className={styles.emptyResult}>미리보기를 실행하면 파일별 결과가 여기에 표시됩니다.</p>}
                {hiddenRowCount > 0 ? <p className={styles.moreResults}>… 외 {hiddenRowCount.toLocaleString("ko-KR")}개</p> : null}
              </div>
            </>
          )}
          {!showRunProgress ? (
            <div className={`${styles.message} ${phase === "failed" ? styles.messageError : phase === "done" ? styles.messageDone : ""}`}>
              {busy ? <Loader2 size={15} className={styles.spinner} aria-hidden="true" /> : phase === "failed" ? <TriangleAlert size={15} aria-hidden="true" /> : <CheckCircle2 size={15} aria-hidden="true" />}
              <span>{message}</span>
            </div>
          ) : null}
        </aside>
      </div>

      <footer className={styles.actions}>
        <span>{remote ? "Mac Studio는 기존 PHOTO_PREPARE_SOURCE 워커 경로를 사용합니다." : "RAW는 세기만 하며 이동·복사·삭제하지 않습니다."}</span>
        <div>
          {firstRoundTarget ? <JpgPrepFirstRound open={firstRoundOpen} setOpen={setFirstRoundOpen} target={firstRoundTarget} /> : null}
          {!remote && destination ? (
            <PhotoToolButton onClick={onOpenPhotoSelect}>{bridgeEmbedded ? "Bridge로" : "사진 셀렉으로 이동"}</PhotoToolButton>
          ) : completedRemote ? null : (
            <>
              <PhotoToolButton onClick={() => void preview()} disabledReason={busy ? "JPG 작업을 처리하고 있습니다." : !(remote ? remoteSelection : root) ? "작업 폴더를 선택해 주세요." : null}>미리보기</PhotoToolButton>
              <PhotoToolButton variant="primary" onClick={() => void run()}
                disabledReason={busy ? "JPG 작업을 처리하고 있습니다."
                  : !(remote ? remoteSelection : root) ? "작업 폴더를 선택해 주세요."
                  : phase !== "ready" && phase !== "stopped" || !remote && !plan ? "미리보기에서 정리할 파일을 확인해 주세요."
                  : !remote && !plan?.rows.some(({ status }) => status === "move") ? "옮길 JPG가 없습니다." : null}>JPG정리 실행</PhotoToolButton>
            </>
          )}
        </div>
      </footer>

      {remotePickerOpen ? (
        <PhotoSourcePicker
          onCancel={() => setRemotePickerOpen(false)}
          onSelectRemote={(selection) => {
            setRemoteSelection(selection);
            setRemotePickerOpen(false);
            setPhase("idle");
            setPlan(null);
            setRunProgress(null);
            setCompletedRemote(null);
            setFirstRoundOpen(false);
            setMessage("미리보기를 눌러 Mac Studio JPG정리를 준비하세요.");
          }}
        />
      ) : null}
    </section>
  );
}
