"use client";

import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  FolderOpen,
  LoaderCircle,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import type { ReactNode, RefObject } from "react";

import type { BridgeRecentFoldersControl } from "@/components/olivia-bridge/useOliviaBridgeLocalOpen";
import type { BridgeFolderTrailItem } from "@/lib/photo-bridge/recentFolder";
import type { BridgeSelectionSource } from "@/lib/photo-bridge/toolLinkage";
import styles from "./OliviaBridgeWorkspace.module.css";

type SceneStatus = {
  status: string;
  stage: string;
  completed: number;
  total: number;
};

type AdobeMarkStatus = {
  total: number;
  read: number;
  rated: number;
  colored: number;
  failed: number;
  failedFileNames: string[];
  firstError?: string | null;
};

const openedAtFormat = new Intl.DateTimeFormat("ko-KR", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function BridgeRecentFolders({ folders }: { folders: BridgeRecentFoldersControl }) {
  return <div className={styles.recentFolderControl} onBlur={(event) => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) folders.close();
  }} onKeyDown={(event) => {
    if (event.key !== "Escape" || !folders.open) return;
    event.stopPropagation();
    folders.close();
    event.currentTarget.querySelector("button")?.focus();
  }}>
    <button type="button" className={`${styles.folderPickerButton} ${styles.recentFolderButton}`} aria-expanded={folders.open} onClick={folders.toggle}>최근 <ChevronDown size={13} /></button>
    {folders.open ? <div className={styles.pathPopover} aria-label="최근에 연 폴더">
      {folders.loading && !folders.recents.length ? <span role="status">최근 폴더를 읽는 중…</span> : null}
      {folders.error ? <div className={styles.pathIssue}><span>{folders.error}</span><button type="button" onClick={() => void folders.retry()}>다시 시도</button></div> : null}
      {!folders.loading && !folders.error && !folders.recents.length ? <span>최근에 연 폴더가 없습니다.</span> : null}
      {folders.recents.map((entry) => {
        const trail = entry.trail.map(({ name }) => name);
        const unavailable = folders.unavailable.has(entry.id);
        return <div key={entry.id} className={styles.recentFolderRow} data-unavailable={unavailable}>
          <button type="button" disabled={unavailable} onClick={() => void folders.openRecent(entry)} title={trail.join(" / ")}>
            <FolderOpen size={14} /><strong>{trail.at(-1)}</strong><time dateTime={new Date(entry.openedAt).toISOString()}>{openedAtFormat.format(entry.openedAt)}</time>
          </button>
          {unavailable ? <button type="button" onClick={() => folders.refind(entry.id)}>다시 찾기</button> : null}
        </div>;
      })}
    </div> : null}
  </div>;
}

export function OliviaBridgeTopBars({
  hasActiveFolder,
  sceneStatus,
  connectionLabel,
  onOpenSceneReview,
  onOpenOlivia,
  folderSourceOpen,
  onOpenFolderSource,
  recentFolders,
  localStatus,
  onRetryLocalLoad,
  dropMessage,
  toolFailure,
  selectionSource,
  onSelectionSourceChange,
  adobeSelectionLoading,
  adobeMarkStatus,
  onRefreshAdobeMarks,
  remoteFolderPath,
  breadcrumbs,
  onOpenBreadcrumb,
  includeNestedJpgs,
  canToggleNestedJpgs,
  onNestedJpgsChange,
  visibleCount,
  totalCount,
  compactFilterButtonRef,
  compactFiltersOpen,
  onOpenCompactFilters,
  onOpenSelection,
  topNotice,
  nasLinkStatus,
}: {
  hasActiveFolder: boolean;
  sceneStatus: SceneStatus;
  connectionLabel: "NAS 연결" | "Mac 연결" | "폴더 미연결";
  onOpenSceneReview: () => void;
  onOpenOlivia: () => void;
  folderSourceOpen: boolean;
  onOpenFolderSource: () => void;
  recentFolders: BridgeRecentFoldersControl;
  localStatus?: {
    id: string;
    reading: boolean;
    verifying: boolean;
    failed: boolean;
    total: number;
    droppedLabel?: string;
    unreadableFolders: readonly string[];
    unreadableFiles: readonly string[];
  };
  onRetryLocalLoad: () => void;
  dropMessage: string;
  toolFailure?: { reason: string; retry: () => void };
  selectionSource: BridgeSelectionSource;
  onSelectionSourceChange: (source: BridgeSelectionSource) => void;
  adobeSelectionLoading: boolean;
  adobeMarkStatus: AdobeMarkStatus;
  onRefreshAdobeMarks: () => void;
  remoteFolderPath?: string;
  breadcrumbs: BridgeFolderTrailItem[];
  onOpenBreadcrumb: (index: number) => void;
  includeNestedJpgs: boolean;
  canToggleNestedJpgs: boolean;
  onNestedJpgsChange: (checked: boolean) => void;
  visibleCount: number;
  totalCount: number;
  compactFilterButtonRef: RefObject<HTMLButtonElement | null>;
  compactFiltersOpen: boolean;
  onOpenCompactFilters: () => void;
  onOpenSelection: () => void;
  topNotice: string;
  nasLinkStatus?: ReactNode;
}) {
  return (
    <>
      <header className={styles.bridgeBar}>
        <strong>Bridge</strong>
        <div className={styles.bridgeHeaderStatus}>
          {hasActiveFolder ? (
            <button
              type="button"
              className={`${styles.sceneStatusButton} ${sceneStatus.status === "complete" ? styles.sceneReady : sceneStatus.status === "error" ? styles.sceneFailed : ""}`}
              onClick={onOpenSceneReview}
              aria-label={sceneStatus.stage}
              title={sceneStatus.stage}
            >
              {sceneStatus.status === "running" ? <LoaderCircle className={styles.spin} size={15} /> : sceneStatus.status === "error" ? <CircleAlert size={15} /> : <Sparkles size={15} />}
              <span>{sceneStatus.status === "running" ? `${sceneStatus.completed}/${sceneStatus.total}` : sceneStatus.stage}</span>
            </button>
          ) : null}
          <span className={styles.connectionState}><i />{connectionLabel}</span>
          <button type="button" className={styles.oliviaEntry} onClick={onOpenOlivia}>Olivia</button>
        </div>
      </header>

      <div className={styles.pathBar}>
        <button
          type="button"
          className={styles.folderPickerButton}
          onClick={(event) => {
            event.stopPropagation();
            onOpenFolderSource();
          }}
          aria-haspopup="dialog"
          aria-expanded={folderSourceOpen}
        >
          <FolderOpen size={17} /> {hasActiveFolder ? "폴더 바꾸기" : "폴더 선택"}
        </button>
        <BridgeRecentFolders folders={recentFolders} />
        <div className={styles.selectionSourceControl} role="group" aria-label="셀렉 기준">
          <span>셀렉 기준</span>
          {(["olivia", "adobe", "both"] as const).map((source) => (
            <button
              key={source}
              type="button"
              data-active={selectionSource === source ? "true" : undefined}
              aria-pressed={selectionSource === source}
              onClick={() => onSelectionSourceChange(source)}
            >
              {source === "olivia" ? "올리비아" : source === "adobe" ? "어도비" : "둘 다"}
            </button>
          ))}
        </div>
        {selectionSource !== "olivia" || (localStatus && adobeMarkStatus.failed) ? (
          <div
            className={styles.adobeMarkStatus}
            title={adobeMarkStatus.failedFileNames.length ? `실패: ${adobeMarkStatus.failedFileNames.join(", ")}${adobeMarkStatus.firstError ? ` · ${adobeMarkStatus.firstError}` : ""}` : undefined}
          >
            <span>{adobeSelectionLoading || (localStatus?.reading && !localStatus.verifying)
              ? `${localStatus ? "별점 확인" : "어도비 별점 읽는 중…"} ${(adobeMarkStatus.read + adobeMarkStatus.failed).toLocaleString("ko-KR")}/${(adobeMarkStatus.total || localStatus?.total || 0).toLocaleString("ko-KR")}`
              : `어도비 별점 ${adobeMarkStatus.rated.toLocaleString("ko-KR")}장 · 컬러 ${adobeMarkStatus.colored.toLocaleString("ko-KR")}장`}</span>
            {adobeMarkStatus.failed ? <b>실패 {adobeMarkStatus.failed.toLocaleString("ko-KR")}장</b> : null}
            <button type="button" disabled={adobeSelectionLoading || localStatus?.reading} onClick={onRefreshAdobeMarks}>{localStatus && adobeMarkStatus.failed ? "다시 시도" : "다시 읽기"}</button>
          </div>
        ) : null}
        <div className={styles.breadcrumbs} aria-label="현재 폴더 경로">
          {remoteFolderPath ? <span>NAS · {remoteFolderPath}</span> : breadcrumbs.length ? breadcrumbs.map((item, index) => (
            <span key={`${item.name}-${index}`}>
              {index ? <ChevronRight size={12} /> : null}
              <button type="button" onClick={() => onOpenBreadcrumb(index)}>{item.name}</button>
            </span>
          )) : <span>{localStatus?.droppedLabel ?? "작업할 촬영 폴더를 선택해 주세요."}</span>}
        </div>
        <label className={styles.nestedJpgPathToggle}>
          <input
            type="checkbox"
            checked={includeNestedJpgs}
            disabled={!canToggleNestedJpgs}
            onChange={(event) => onNestedJpgsChange(event.currentTarget.checked)}
          />
          <span>하위 폴더 JPG 포함</span>
        </label>
        {localStatus ? <span className={`${styles.fileCountSummary} ${styles.localFileCount}`} role="status">
          {localStatus.failed ? "읽기 실패" : localStatus.verifying
            ? `확인 중 · 전체 ${localStatus.total.toLocaleString("ko-KR")}장`
            : localStatus.reading ? `읽는 중 ${localStatus.total.toLocaleString("ko-KR")}장…`
              : `전체 ${localStatus.total.toLocaleString("ko-KR")}장`}
        </span> : <span className={styles.fileCountSummary}>보이는 중 {visibleCount.toLocaleString("ko-KR")} · 전체 {totalCount.toLocaleString("ko-KR")}장</span>}
        {localStatus && (localStatus.unreadableFolders.length > 0 || localStatus.unreadableFiles.length > 0) ? (
          <details key={localStatus.id} className={styles.pathIssues}>
            <summary>{[
              localStatus.unreadableFolders.length ? `읽지 못한 폴더 ${localStatus.unreadableFolders.length.toLocaleString("ko-KR")}` : "",
              localStatus.unreadableFiles.length ? `읽지 못한 파일 ${localStatus.unreadableFiles.length.toLocaleString("ko-KR")}` : "",
            ].filter(Boolean).join(" · ")}</summary>
            <div className={styles.pathPopover}>
              <ul>{[...localStatus.unreadableFolders, ...localStatus.unreadableFiles].map((path) => <li key={path}>{path}</li>)}</ul>
              <button type="button" onClick={onRetryLocalLoad}>다시 시도</button>
            </div>
          </details>
        ) : null}
        <button
          ref={compactFilterButtonRef}
          type="button"
          className={styles.compactFilterEntry}
          aria-expanded={compactFiltersOpen}
          aria-controls="olivia-bridge-folder-panel"
          onClick={onOpenCompactFilters}
        >
          <SlidersHorizontal size={14} /> 필터
        </button>
        <button type="button" className={styles.compactInspectorEntry} onClick={onOpenSelection}><Check size={14} /> 선택한 파일</button>
        {topNotice ? <span className={styles.topNotice} role="status">{topNotice}</span> : null}
        {nasLinkStatus ? <div className={styles.nasLinkStatus} role="status">{nasLinkStatus}</div> : null}
        {dropMessage ? <div className={styles.dropNotice} role="status"><span>{dropMessage}</span><button type="button" onClick={() => recentFolders.refind()}>폴더 열기</button></div> : null}
        {!dropMessage && toolFailure ? <div className={styles.dropNotice} role="status"><span>{toolFailure.reason}</span><button type="button" onClick={toolFailure.retry}>다시 시도</button></div> : null}
      </div>
    </>
  );
}
