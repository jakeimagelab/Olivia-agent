"use client";

import { useEffect } from "react";
import { FolderOpen, Link2, RefreshCw, X } from "lucide-react";
import type {
  PersonSelectRawLabelNames,
  PersonSelectRawMatchMode,
  PersonSelectRawMatchPathPlan,
  PersonSelectRawMatchSource,
} from "@/lib/person-select/rawMatch";
import type { usePersonSelectRawConnection } from "./hooks/usePersonSelectRawConnection";
import type { IndividualRawScope } from "@/lib/person-select/rawMatchAdmin";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";

type RawMatchReviewer = {
  id: string;
  display_name: string;
  role_label: string | null;
};

export function RawMatchDialog({ mode, onModeChange, source, onSourceChange, labelNames, onLabelNamesChange, isShared, reviewerScope, onReviewerScopeChange, reviewers, customerScope, selectedCount, submittedCount, currentCount, pathPlan, busy, connection, runError, onClose, onRun }: {
  mode: PersonSelectRawMatchMode;
  onModeChange: (mode: PersonSelectRawMatchMode) => void;
  source: PersonSelectRawMatchSource;
  onSourceChange: (source: PersonSelectRawMatchSource) => void;
  labelNames: PersonSelectRawLabelNames;
  onLabelNamesChange: (labels: PersonSelectRawLabelNames) => void;
  isShared: boolean;
  reviewerScope: string;
  onReviewerScopeChange: (scope: string) => void;
  reviewers: RawMatchReviewer[];
  customerScope: IndividualRawScope | null;
  selectedCount: number;
  submittedCount: number;
  currentCount: number;
  pathPlan: PersonSelectRawMatchPathPlan;
  busy: boolean;
  connection: Pick<ReturnType<typeof usePersonSelectRawConnection>,
    "workerOnline" | "checkWorker" | "openPicker" | "linking" | "error" | "clearError" | "verifiedCount">;
  runError: string;
  onClose: () => void;
  onRun: () => void;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, onClose]);
  const action = mode === "mark" ? "로우 셀렉" : "RAW 매칭";
  const countLabel = `${selectedCount.toLocaleString()}장`;
  const runLabel = customerScope ? `${countLabel} ${action} 실행` : `${action} 실행`;
  const includeDrafts = source === "current";
  const { workerOnline, linking, verifiedCount } = connection;
  const linked = Boolean(pathPlan.sourcePath);
  const needsFolder = !linked || Boolean(connection.error);
  const emptyScope = selectedCount === 0;
  const problem = connection.error || runError;
  function connectionStatus() {
    if (linking) return "Mac Studio의 JPG 원본과 프로젝트 사진을 대조하고 있어요.";
    if (workerOnline === null) return "Mac Studio 상태를 확인하고 있어요.";
    if (!workerOnline) return "Mac Studio에 연결할 수 없습니다. 작업 앱을 켠 뒤 다시 확인하세요.";
    if (!linked) return isShared
      ? "Mac Studio에서 프로젝트에 올린 JPG 원본 폴더를 연결하세요. 사진은 다시 올리지 않습니다."
      : "Mac Studio에서 고객별 폴더가 모두 들어 있는 JPG 원본 폴더를 연결하세요. 사진은 다시 올리지 않습니다.";
    if (emptyScope) return "선택한 기준에 고른 사진이 없어요.";
    if (verifiedCount !== null) return `JPG 원본 ${verifiedCount.toLocaleString()}장 확인 · ${pathPlan.sourcePath}`;
    return "";
  }

  function renderAction() {
    if (linking) return <button type="button" className={styles.primary} disabled>폴더 확인 중</button>;
    if (workerOnline !== true) return <button type="button" className={styles.primary} disabled={busy || workerOnline === null} onClick={() => void connection.checkWorker()}>
      <RefreshCw size={15} />{workerOnline === null ? "연결 확인 중" : "Mac Studio 다시 확인"}
    </button>;
    if (needsFolder) return <>
      {linked ? <button type="button" className={styles.secondary} disabled={busy} onClick={connection.clearError}>기존 폴더 유지</button> : null}
      <button type="button" className={styles.primary} disabled={busy} onClick={connection.openPicker}><FolderOpen size={15} />JPG 폴더 연결</button>
    </>;
    return <button type="button" className={styles.primary} disabled={busy || emptyScope} onClick={onRun}><Link2 size={15} />{busy ? "시작 중" : runLabel}</button>;
  }

  const status = connectionStatus();
  return <div className={styles.modalBackdrop} onClick={() => { if (!busy) onClose(); }}>
    <section className={`${styles.pinDialog} ${styles.rawMatchDialog}`} role="dialog" aria-modal="true" aria-labelledby="raw-match-title" onClick={(event) => event.stopPropagation()}>
      <div className={styles.modalTop}>
        <div>
          <p className={styles.eyebrow}>{customerScope ? "프로젝트 전체" : "관리자 실행"}</p>
          <h2 id="raw-match-title">{customerScope ? `${action} 확인` : "RAW 실행 확인"}</h2>
          <p>{mode === "mark"
            ? "RAW 원본 옆의 XMP에 고객 별점과 컬러를 기록합니다."
            : customerScope
              ? "선택본과 매칭된 RAW를 Selected_RAW 안에 고객별 폴더로 나눠 복사합니다."
              : "원본은 변경하지 않고 확정된 RAW만 Selected_RAW 폴더로 복사합니다."}</p>
        </div>
        <button type="button" className={styles.weak} aria-label="닫기" disabled={busy} onClick={onClose}><X size={20} /></button>
      </div>
      <div className={styles.rawMatchBody}>
        <fieldset className={styles.rawMatchOptions} disabled={busy}>
          <legend>실행 방식</legend>
          <label><input autoFocus type="radio" name="raw-mode" value="copy" checked={mode === "copy"} onChange={() => onModeChange("copy")} /><span><strong>RAW 매칭</strong> — Selected_RAW로 복사</span></label>
          <label><input type="radio" name="raw-mode" value="mark" checked={mode === "mark"} onChange={() => onModeChange("mark")} /><span><strong>로우 셀렉</strong> — 별점·컬러 표시</span></label>
        </fieldset>
        <fieldset className={styles.rawMatchOptions} disabled={busy}>
          <legend>매칭할 선택본</legend>
          <label><input type="radio" name="raw-source" value="submitted" checked={!includeDrafts} onChange={() => onSourceChange("submitted")} />최종 제출본만</label>
          <label><input type="radio" name="raw-source" value="current" checked={includeDrafts} onChange={() => onSourceChange("current")} />지금 고른 상태 <small>제출 전 포함</small></label>
        </fieldset>
        {customerScope ? <div className={styles.rawCustomers}>
          <p>열어 둔 고객 폴더와 검색·필터는 매칭 범위에 영향을 주지 않습니다.</p>
          <ul aria-label="고객별 선택본">
            {customerScope.rows.map((row) => <li key={row.id}>
              <span>{row.name}</span>
              <small>{row.submitted ? "제출" : "미제출"}</small>
              {row.excluded ? <small>{row.excluded.toLocaleString()}장 제외</small> : <span>{row.count.toLocaleString()}장</span>}
            </li>)}
          </ul>
        </div> : null}
        {isShared ? <div className={styles.field}><label htmlFor="raw-reviewer-scope">검토자</label><select id="raw-reviewer-scope" className={styles.select} disabled={busy} value={reviewerScope} onChange={(event) => onReviewerScopeChange(event.target.value)}><option value="all">전체 합집합</option>{reviewers.map((reviewer) => <option key={reviewer.id} value={reviewer.id}>{reviewer.display_name}{reviewer.role_label ? ` · ${reviewer.role_label}` : ""}</option>)}</select></div> : null}
        {mode === "mark" ? <div className={styles.rawLabelSettings}><span>컬러 라벨 이름</span>{([6, 7, 8, 9] as const).map((value) => <label key={value}><b>{value}</b><input className={styles.input} disabled={busy} value={labelNames[value]} maxLength={80} onChange={(event) => onLabelNamesChange({ ...labelNames, [value]: event.target.value })} /></label>)}</div> : null}
        {linked ? <dl className={styles.rawMatchPaths}>
          <div><dt>JPG 위치</dt><dd className={styles.rawFolder}>
            <span>{pathPlan.sourcePath}</span>
            {workerOnline && !connection.error ? <button type="button" className={styles.secondary} disabled={busy} onClick={connection.openPicker}><FolderOpen size={14} />폴더 변경</button> : null}
          </dd></div>
          <div><dt>RAW 검색 범위</dt><dd>{pathPlan.shootingPath}</dd></div>
          <div><dt>{mode === "mark" ? "표시 위치" : "결과 저장 위치"}</dt><dd>{mode === "mark" ? `${pathPlan.shootingPath} · RAW 옆 XMP` : pathPlan.outputPath}</dd></div>
        </dl> : null}
      </div>
      <div className={styles.rawMatchCount} role="status">
        {customerScope ? <>
          <strong>매칭 대상 {customerScope.customerCount.toLocaleString()}명 · {countLabel}</strong>
          {customerScope.draftCount > 0 ? <span>미제출 {customerScope.draftCount.toLocaleString()}장 {includeDrafts ? "포함" : "제외"}</span> : null}
        </> : <>
          <strong>매칭할 사진 {countLabel}</strong>
          <span>제출본 {submittedCount.toLocaleString()}장 · 제출 전 {currentCount.toLocaleString()}장</span>
        </>}
      </div>
      {problem ? <div className={styles.warning} role="alert">{problem}</div> : null}
      {status ? <p className={styles.rawConnectionStatus} role="status">{status}</p> : null}
      <div className={styles.modalActions}>
        <button type="button" className={styles.secondary} disabled={busy} onClick={onClose}>취소</button>
        {renderAction()}
      </div>
    </section>
  </div>;
}

export function RawMatchResult({ result, at, busy, onClear, onRetry }: { result: Record<string, unknown> | null; at: string | null; busy: boolean; onClear: () => void; onRetry: () => void }) {
  if (!result) return null;
  const list = (value: unknown) => (Array.isArray(value) ? value : []) as Record<string, unknown>[];
  if (result.message && result.matchedCount === undefined) return <div className={styles.result}>{String(result.message)}</div>;
  if (result.error) {
    const diagnostics = result.diagnostics && typeof result.diagnostics === "object" ? result.diagnostics as Record<string, unknown> : null;
    return <div className={styles.rawFailure} role="alert"><strong>실패 · {String(result.error)}</strong><span>단계: {String(result.stage ?? "확인 필요")} · {new Date().toLocaleString("ko-KR")}</span><div><details><summary>자세히</summary><pre>{JSON.stringify(diagnostics ?? result, null, 2)}</pre></details><button type="button" className={styles.secondary} disabled={busy} onClick={onRetry}>다시 시도</button></div></div>;
  }
  if (result.cleared === true) {
    return <div className={styles.result}>{`로우 셀렉 지우기 · 기존 값 복원 ${Number(result.restoredCount ?? 0)}개 · 새 XMP 삭제 ${Number(result.deletedCount ?? 0)}개 · 실패 ${list(result.failed).length}개`}</div>;
  }
  if (result.mode === "mark") {
    const reviewRequired = list(result.reviewRequired);
    const failed = list(result.markFailures);
    return <div className={styles.result}>
      <div className={styles.rawResultLine}><span>{`로우 셀렉${at ? ` (${new Date(at).toLocaleString("ko-KR")})` : ""} · 별점 ${Number(result.ratingCount ?? 0)}장 · 컬러 ${Number(result.colorCount ?? 0)}장 · 확인 필요 ${reviewRequired.length + failed.length}장 · 충돌 ${Number(result.conflictCount ?? 0)}장`}</span><button type="button" className={styles.secondary} disabled={busy || !Array.isArray(result.markedSidecars) || !result.markedSidecars.length} onClick={() => { if (window.confirm("이번 로우 셀렉 작업에서 바꾼 XMP를 이전 값으로 복원할까요? 새로 만든 XMP는 삭제됩니다.")) onClear(); }}>로우 셀렉 지우기</button></div>
      {failed.length ? <ul className={styles.failureList}>{failed.map((item, index) => <li key={`mf-${index}`}>{String(item.raw)}: {String(item.error)}</li>)}</ul> : null}
    </div>;
  }
  const missing = list(result.missing); const ambiguous = list(result.ambiguous); const conflicts = list(result.conflicts); const notSubmitted = Array.isArray(result.notSubmitted) ? result.notSubmitted.map(String) : [];
  const reviewRequired = list(result.reviewRequired);
  const sourceLabel = result.source === "current" ? "제출 전 포함" : "최종 제출본";
  const storageLabel = typeof result.storageRootLabel === "string" ? result.storageRootLabel : "촬영 폴더";
  const rawSearchPath = typeof result.rawSearchRelativePath === "string"
    ? result.rawSearchRelativePath.replace(/^root-\d+\/?/u, "")
    : "";
  const outputPath = String(result.outputRelativePath ?? "Selected_RAW");
  const destination = [storageLabel, rawSearchPath, outputPath].filter(Boolean).join("/");
  const reviewRequiredCount = reviewRequired.length || missing.length + ambiguous.length + conflicts.length;
  const reviewReason = (reason: unknown) => reason === "time_mismatch" ? "촬영시각 불일치" : reason === "multiple_candidates" ? "후보 여러 개" : reason === "missing_time" ? "촬영시각 없음" : reason === "raw_missing" ? "RAW 없음" : reason === "conflict" ? "대상 파일 충돌" : reason === "copy_failed" ? "RAW 복사 실패" : "확인 필요";
  return <div className={styles.result}>
    <div>{`RAW 매칭${at ? ` (${new Date(at).toLocaleString("ko-KR")})` : ""} · ${sourceLabel} · 고른 사진 ${Number(result.selectedCount ?? 0)}장 · 새로 복사 ${Number(result.matchedCount ?? 0)}장 · 이미 있음 ${Number(result.alreadyCopiedCount ?? 0)}장 · 확인 필요 ${reviewRequiredCount}장 → ${destination}`}</div>
    {notSubmitted.length ? <div className={styles.skippedFolders}>미제출로 빠진 사람: {notSubmitted.join(" / ")}</div> : null}
    {reviewRequired.length ? <ul className={styles.failureList}>{reviewRequired.map((item, index) => <li key={`r-${index}`}>{String(item.owner)} · {String(item.jpg)}: {reviewReason(item.reason)}{item.stage ? ` · ${String(item.stage)}` : ""}{item.error ? ` · ${String(item.error)}` : ""}{Array.isArray(item.candidates) && item.candidates.length ? ` (${item.candidates.length}개 후보)` : ""}</li>)}</ul> : <>
      {missing.length ? <ul className={styles.failureList}>{missing.map((item, index) => <li key={`m-${index}`}>{String(item.name)} · {String(item.jpg)}: RAW를 찾지 못했어요</li>)}</ul> : null}
      {ambiguous.length ? <ul className={styles.failureList}>{ambiguous.map((item, index) => <li key={`a-${index}`}>{String(item.name)} · {String(item.jpg)}: 같은 이름의 RAW가 여러 개라 직접 확인이 필요해요 ({Array.isArray(item.candidates) ? item.candidates.length : 0}개)</li>)}</ul> : null}
      {conflicts.length ? <ul className={styles.failureList}>{conflicts.map((item, index) => <li key={`c-${index}`}>{String(item.name)} · {String(item.raw)}: 같은 이름의 다른 파일이 이미 있어 덮어쓰지 않았어요</li>)}</ul> : null}
    </>}
  </div>;
}
