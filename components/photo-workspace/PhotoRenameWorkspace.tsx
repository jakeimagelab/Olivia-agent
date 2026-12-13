"use client";

import { useBridgeChatAutostart } from "./useBridgeChatAutostart";
import { PhotoToolButton } from "./PhotoToolTheme";
import { usePhotoToolRunCommand } from "./usePhotoToolRunCommand";
import { reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import { resolveBridgeLocalJpgs } from "@/lib/photo-bridge/standaloneLocalFiles";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { CheckCircle2, ChevronLeft, ChevronRight, FolderOpen, Loader2, TriangleAlert } from "lucide-react";
import { executeRenamePlan } from "@/lib/photoRename/executeRenamePlan";
import {
  buildRenamePlan,
  collectRenameSourceFiles,
  planRenameFilename,
  type RenamePlan,
  type RenamePreviewStatus,
  type RenameSettings,
  type RenameSourceFile,
  type RenameTransferMode,
} from "@/lib/photoRename/renamePlan";
import type { RenameMode } from "@/lib/photoRename/naming";
import styles from "./PhotoRenameWorkspace.module.css";
import { usePhotoToolProgress } from "./usePhotoToolProgress";

type Phase = "idle" | "previewing" | "ready" | "running" | "done" | "failed";
const PREVIEW_PAGE_SIZE = 25;

const STATUS_LABEL: Record<RenamePreviewStatus, string> = {
  READY: "변경",
  SKIP: "건너뜀",
  DUPLICATE: "중복",
  ERROR: "오류",
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "알 수 없는 오류가 발생했습니다.";
}

async function ensureWritePermission(directory: FileSystemDirectoryHandle): Promise<void> {
  const handle = directory as any;
  if (typeof handle.queryPermission !== "function") return;
  let permission = await handle.queryPermission({ mode: "readwrite" });
  if (permission !== "granted" && typeof handle.requestPermission === "function") {
    permission = await handle.requestPermission({ mode: "readwrite" });
  }
  if (permission !== "granted") throw new Error(`${directory.name} 폴더의 읽기·쓰기 권한이 필요합니다.`);
}

export default function PhotoRenameWorkspace({ rootDir, selectedPaths, chat, canAutostart = false, embedded = false }: {
  rootDir: FileSystemDirectoryHandle | null;
  selectedPaths?: readonly string[];
  chat?: BridgeChatTaskHandoff;
  canAutostart?: boolean;
  embedded?: boolean;
}) {
  // 이름변경은 항상 현재 작업 폴더 안에서만 안전하게 처리한다. T컷에서 임시로
  // 고른 폴더를 이 화면의 대상 폴더로 전파하지 않는다.
  const transferMode: RenameTransferMode = "same-folder";
  const initialPattern = chat?.options.pattern;
  const [pattern, setPattern] = useState(initialPattern);
  const [renameMode, setRenameMode] = useState<RenameMode>(chat?.options.prefix && !initialPattern ? "custom-prefix" : "template");
  const [templateText, setTemplateText] = useState(initialPattern ?? (chat ? "사진_" : ""));
  const [startNumber, setStartNumber] = useState(chat?.options.startNumber ?? 1);
  const [digits, setDigits] = useState(chat?.options.digits ?? 3);
  const [customText, setCustomText] = useState(chat?.options.prefix ?? "");
  const [includeSubdirectories, setIncludeSubdirectories] = useState(true);
  const [plan, setPlan] = useState<RenamePlan | null>(null);
  const [sample, setSample] = useState<RenameSourceFile | null>(null);
  const [page, setPage] = useState(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState({ current: 0, total: 0, name: "" });
  const previewVersion = useRef(0);
  const executing = useRef(false);
  const statusId = useId();
  usePhotoToolProgress("이름변경", !chat && phase === "running", progress.current, progress.total, progress.name);

  const settings = useMemo<RenameSettings>(() => ({
    mode: renameMode,
    template: { text: templateText, pattern, startNumber, digits },
    customText,
    includeSubdirectories,
    transferMode,
  }), [customText, digits, includeSubdirectories, pattern, renameMode, startNumber, templateText]);
  const running = phase === "previewing" || phase === "running";
  const emptySelection = selectedPaths?.length === 0;
  const firstSelectedPath = selectedPaths?.[0];
  const previewReason = !rootDir ? "작업 폴더를 선택해 주세요."
    : emptySelection ? "선택된 JPG가 없습니다."
    : phase === "previewing" ? "파일명과 충돌을 확인하고 있습니다."
    : phase === "running" ? "파일 이름을 변경하고 있습니다." : null;

  const invalidate = () => {
    if (running) return;
    previewVersion.current += 1;
    setPlan(null);
    setPage(0);
    setMessage("");
    setPhase("idle");
  };

  useEffect(() => {
    previewVersion.current += 1;
    setPlan(null);
    setPage(0);
    if (!executing.current) {
      setMessage("");
      setPhase("idle");
    }
  }, [rootDir, selectedPaths]);

  useEffect(() => {
    let active = true;
    setSample(null);
    if (rootDir && !emptySelection) {
      const readSample = firstSelectedPath
        ? resolveBridgeLocalJpgs(rootDir, [firstSelectedPath])
        : collectRenameSourceFiles(rootDir, includeSubdirectories, 1);
      void readSample.then(([first]) => {
        if (active) setSample(first ?? null);
      }).catch(() => {
        if (active) setSample(null);
      });
    }
    return () => { active = false; };
  }, [emptySelection, firstSelectedPath, includeSubdirectories, rootDir]);

  const preview = async () => {
    if (!rootDir || previewReason || executing.current) return;
    const version = ++previewVersion.current;
    setPhase("previewing");
    setMessage("");
    try {
      const nextPlan = await buildRenamePlan({ root: rootDir, destination: null, settings, selectedPaths });
      if (version !== previewVersion.current) return;
      setPlan(nextPlan);
      setPage(0);
      setPhase("ready");
      return nextPlan;
    } catch (error) {
      if (version !== previewVersion.current) return;
      setPlan(null);
      setMessage(errorMessage(error));
      setPhase("failed");
      reportBridgeChatJob(chat, "error", errorMessage(error));
    }
  };

  const execute = async (approvedPlan = plan, command = chat) => {
    if (!rootDir || !approvedPlan?.readyCount || approvedPlan.blocked || running || executing.current) return;
    const confirmed = window.confirm(`${approvedPlan.readyCount.toLocaleString("ko-KR")}개 파일의 이름을 같은 폴더에서 변경합니다.\n\n원본을 직접 바꾸지 않고 복사 → size·SHA-256 검증 → 전체 검증 성공 후 기존 이름을 정리하는 방식으로 처리합니다.\n\n계속하시겠습니까?`);
    if (!confirmed) {
      reportBridgeChatJob(command, "cancelled", "이름 변경을 취소했습니다.");
      return;
    }

    executing.current = true;
    setPhase("running");
    setMessage("");
    setProgress({ current: 0, total: approvedPlan.readyCount, name: "" });
    try {
      await ensureWritePermission(rootDir);
      reportBridgeChatJob(command, "running", "파일 이름을 변경하고 검증하는 중입니다.", 0, approvedPlan.readyCount);
      const result = await executeRenamePlan(approvedPlan, transferMode, (current, total, name) => {
        setProgress({ current, total, name });
        reportBridgeChatJob(command, "running", name, current, total);
      });
      reportBridgeChatJob(command, "done", `이름변경 완료 ${result.changedCount}장 · 무결성 검사 완료`, result.changedCount, approvedPlan.readyCount);
      setMessage(`${result.changedCount.toLocaleString("ko-KR")}개 파일 이름 변경 완료 · SHA-256 무결성 검사 성공`);
      setPhase("done");
    } catch (error) {
      reportBridgeChatJob(command, "error", errorMessage(error));
      setMessage(errorMessage(error));
      setPhase("failed");
    } finally {
      executing.current = false;
    }
  };

  useBridgeChatAutostart(chat, Boolean(canAutostart && !previewReason), async () => {
    reportBridgeChatJob(chat, "running", "변경할 파일명과 충돌을 확인하고 있습니다.");
    const checked = await preview();
    if (!checked) return;
    if (checked.blocked) {
      reportBridgeChatJob(chat, "error", "중복 또는 오류가 있습니다. 작업 창의 미리보기를 확인해 주세요.");
    } else if (!checked.readyCount) {
      reportBridgeChatJob(chat, "done", "이름을 변경할 파일이 없습니다.");
    } else {
      await execute(checked);
    }
  });

  const runReason = previewReason ?? (phase === "done" ? "현재 목록의 이름 변경을 완료했습니다."
    : !plan ? "미리보기로 변경할 파일명을 확인해 주세요."
    : plan.blocked ? "미리보기에서 중복이나 오류를 확인해 주세요."
    : !plan.readyCount ? "이름을 변경할 파일이 없습니다." : null);
  usePhotoToolRunCommand(async (task) => {
    if (phase === "done") {
      reportBridgeChatJob(task, "done", "현재 목록의 이름 변경을 이미 완료했습니다.");
      return;
    }
    if (runReason) return runReason;
    await execute(plan, task);
  });

  const sampleSource = sample ?? { name: "IMG_0001.jpg", parent: { name: rootDir?.name ?? "촬영 폴더" } };
  const sampleChange = planRenameFilename(sampleSource, settings, 0);
  const firstRow = plan?.rows[0];
  const pageStart = page * PREVIEW_PAGE_SIZE;
  const visibleRows = plan?.rows.slice(pageStart, pageStart + PREVIEW_PAGE_SIZE) ?? [];
  const pageCount = Math.ceil((plan?.rows.length ?? 0) / PREVIEW_PAGE_SIZE);

  return (
    <section className={styles.surface} aria-label="사진 이름변경">
      {!embedded ? <h2 className={styles.title}>이름변경</h2> : null}
      <div className={styles.scope}>
        <FolderOpen size={15} aria-hidden="true" />
        <strong>{rootDir?.name ?? "작업 폴더 미지정"}</strong>
        <span>{selectedPaths ? `선택 JPG ${selectedPaths.length.toLocaleString("ko-KR")}장` : "폴더 전체"}</span>
        <span>같은 폴더에서 이름 변경</span>
      </div>
      {!rootDir && !embedded ? <p className={styles.notice}>사진 셀렉 또는 사진 분류에서 작업 폴더를 지정하면 이름을 변경할 수 있습니다.</p> : null}

      <div className={styles.layout}>
        <fieldset className={styles.settings} disabled={running}>
          <legend>새 파일 이름</legend>
          <label className={styles.field}>
            이름 규칙
            <select value={renameMode} onChange={(event) => { setRenameMode(event.target.value as RenameMode); invalidate(); }}>
              <option value="template">텍스트 + 일련번호</option>
              <option value="custom-prefix">텍스트 + 기존 파일명</option>
              <option value="parent-prefix">직속 폴더명 + 기존 파일명</option>
            </select>
          </label>
          {renameMode === "template" ? <>
            <label className={styles.field}>
              {pattern ? "파일명 패턴" : "텍스트"}
              <input value={templateText} placeholder="예: 촬영명_" onChange={(event) => {
                setTemplateText(event.target.value);
                setPattern(undefined);
                invalidate();
              }} />
            </label>
            <div className={styles.sequence}>
              <label className={styles.field}>
                시작 번호
                <input type="number" min={0} value={startNumber} onChange={(event) => { setStartNumber(Number(event.target.value)); invalidate(); }} />
              </label>
              <label className={styles.field}>
                번호 자릿수
                <select value={digits} onChange={(event) => { setDigits(Number(event.target.value)); invalidate(); }}>
                  {[1, 2, 3, 4, 5].map((digit) => <option key={digit} value={digit}>{digit}자리</option>)}
                </select>
              </label>
            </div>
          </> : null}
          {renameMode === "custom-prefix" ? <label className={styles.field}>
            파일명 앞에 붙일 텍스트
            <input value={customText} placeholder="예: 촬영명_" onChange={(event) => { setCustomText(event.target.value); invalidate(); }} />
          </label> : null}
          {!selectedPaths ? <label className={styles.option}>
            <input type="checkbox" checked={includeSubdirectories} onChange={(event) => {
              setIncludeSubdirectories(event.target.checked);
              invalidate();
            }} />
            하위 폴더 포함
          </label> : null}
        </fieldset>

        <section className={styles.preview} aria-label="새 파일 이름 미리보기">
          <h3>{firstRow || sample ? "첫 파일 미리보기" : "파일명 예시"}</h3>
          <dl className={styles.sample}>
            <div><dt>현재 이름</dt><dd>{firstRow?.name ?? sampleSource.name}</dd></div>
            <div><dt>새 이름</dt><dd>{firstRow?.targetName ?? (sampleChange.status === "ERROR" ? "—" : sampleChange.targetName)}</dd></div>
          </dl>
          <div className={styles.actions}>
            <PhotoToolButton onClick={() => void preview()} disabled={Boolean(previewReason)}
              aria-describedby={previewReason ? statusId : undefined}>
              {phase === "previewing" ? "확인 중…" : "미리보기"}
            </PhotoToolButton>
            <PhotoToolButton variant="primary" onClick={() => void execute()} disabled={Boolean(runReason)}
              aria-describedby={runReason ? statusId : undefined}>
              {plan?.readyCount ? `이름 변경 (${plan.readyCount.toLocaleString("ko-KR")}개)` : "이름 변경"}
            </PhotoToolButton>
          </div>
          <div id={statusId} className={styles.feedback} data-phase={phase} role="status">
            {phase === "running" ? <>
              <Loader2 size={15} className="spin-icon" aria-hidden="true" />
              <span>복사 및 무결성 검사 {progress.current} / {progress.total} {progress.name}</span>
            </> : <>
              {phase === "done" ? <CheckCircle2 size={15} aria-hidden="true" /> : null}
              {phase === "failed" || plan?.blocked ? <TriangleAlert size={15} aria-hidden="true" /> : null}
              <span>{message || runReason}</span>
            </>}
          </div>
        </section>
      </div>

      {plan ? <section className={styles.results} aria-label="변경 목록">
        <div className={styles.resultsHeading}>
          <h3>변경 목록 <span>{plan.discoveredCount.toLocaleString("ko-KR")}개</span></h3>
          <ul className={styles.stats}>
            <li>변경 대상 <strong>{plan.readyCount.toLocaleString("ko-KR")}</strong></li>
            <li>건너뜀 <strong>{plan.skipCount.toLocaleString("ko-KR")}</strong></li>
            <li data-issue={plan.duplicateCount > 0}>중복 <strong>{plan.duplicateCount.toLocaleString("ko-KR")}</strong></li>
            <li data-issue={plan.errorCount > 0}>오류 <strong>{plan.errorCount.toLocaleString("ko-KR")}</strong></li>
          </ul>
        </div>
        {visibleRows.length ? <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead><tr><th scope="col">현재 경로</th><th scope="col">새 파일 이름</th><th scope="col">상태</th></tr></thead>
            <tbody>{visibleRows.map((row) => <tr key={row.path}>
              <td>{row.path}</td>
              <td>{row.targetName}</td>
              <td>
                <span className={styles.badge} data-status={row.status}>{STATUS_LABEL[row.status]}</span>
                {row.status !== "READY" ? <small>{row.message}</small> : null}
              </td>
            </tr>)}</tbody>
          </table>
        </div> : <p className={styles.notice}>변경 목록에 표시할 JPG가 없습니다.</p>}
        {pageCount > 1 ? <nav className={styles.pagination} aria-label="변경 목록 페이지">
          <PhotoToolButton disabled={page === 0} onClick={() => setPage((current) => current - 1)} aria-label="이전 페이지">
            <ChevronLeft size={15} aria-hidden="true" />
          </PhotoToolButton>
          <span>{page + 1} / {pageCount}</span>
          <PhotoToolButton disabled={page + 1 === pageCount} onClick={() => setPage((current) => current + 1)} aria-label="다음 페이지">
            <ChevronRight size={15} aria-hidden="true" />
          </PhotoToolButton>
        </nav> : null}
      </section> : null}
    </section>
  );
}
