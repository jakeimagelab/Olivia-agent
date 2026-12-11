"use client";

import {
  Check,
  ChevronDown,
  FolderOpen,
  SlidersHorizontal,
} from "lucide-react";
import type { ReactNode, RefObject } from "react";

import type { BridgeRecentFoldersControl } from "@/components/olivia-bridge/useOliviaBridgeLocalOpen";
import type { BridgeSelectionSource } from "@/lib/photo-bridge/toolLinkage";
import styles from "./OliviaBridgeWorkspace.module.css";

type AdobeMarkStatus = {
  total: number;
  read: number;
  rated: number;
  colored: number;
  failed: number;
  failedFileNames: string[];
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
  rightTools,
  searchStatus,
  ratingCount,
  colorCount,
  hasActiveFolder,
  folderSourceOpen,
  onOpenFolderSource,
  recentFolders,
  localStatus,
  onRetryLocalLoad,
  dropMessage,
  onOpenDroppedFolder,
  toolFailure,
  selectionSource,
  onSelectionSourceChange,
  adobeSelectionLoading,
  adobeMarkStatus,
  onRefreshAdobeMarks,
  includeNestedJpgs,
  canToggleNestedJpgs,
  onNestedJpgsChange,
  compactFilterButtonRef,
  compactFiltersOpen,
  onOpenCompactFilters,
  onOpenSelection,
  topNotice,
}: {
  rightTools: ReactNode;
  searchStatus?: ReactNode;
  ratingCount: number;
  colorCount: number;
  hasActiveFolder: boolean;
  folderSourceOpen: boolean;
  onOpenFolderSource: () => void;
  recentFolders: BridgeRecentFoldersControl;
  localStatus?: {
    id: string;
    reading: boolean;
    verifying: boolean;
    failed: boolean;
    total: number;
    unreadableFolders: readonly string[];
    unreadableFiles: readonly string[];
  };
  onRetryLocalLoad: () => void;
  dropMessage: string;
  onOpenDroppedFolder?: () => Promise<void>;
  toolFailure?: { reason: string; retry: () => void };
  selectionSource: BridgeSelectionSource;
  onSelectionSourceChange: (source: BridgeSelectionSource) => void;
  adobeSelectionLoading: boolean;
  adobeMarkStatus: AdobeMarkStatus;
  onRefreshAdobeMarks: () => void;
  includeNestedJpgs: boolean;
  canToggleNestedJpgs: boolean;
  onNestedJpgsChange: (checked: boolean) => void;
  compactFilterButtonRef: RefObject<HTMLButtonElement | null>;
  compactFiltersOpen: boolean;
  onOpenCompactFilters: () => void;
  onOpenSelection: () => void;
  topNotice: string;
}) {
  return (
    <>
      <div className={styles.pathBar} data-bridge-toolbar>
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
          <FolderOpen size={17} /> {hasActiveFolder ? "폴더 바꾸기" : "폴더 열기"}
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
        <div className={styles.adobeMarkStatus} title={adobeMarkStatus.failed ? "어도비 별점을 읽지 못했습니다. 다시 읽기를 눌러 주세요." : undefined}>
          <span>★{ratingCount.toLocaleString("ko-KR")} · 컬러 {colorCount.toLocaleString("ko-KR")}</span>
          <button type="button" disabled={!hasActiveFolder || adobeSelectionLoading || localStatus?.reading} onClick={onRefreshAdobeMarks}>다시 읽기</button>
        </div>
        <label className={styles.nestedJpgPathToggle}>
          <input
            type="checkbox"
            checked={includeNestedJpgs}
            disabled={!canToggleNestedJpgs}
            onChange={(event) => onNestedJpgsChange(event.currentTarget.checked)}
          />
          <span>하위 폴더 포함</span>
        </label>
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
          <SlidersHorizontal size={14} /> 네비게이터
        </button>
        <button type="button" className={styles.compactInspectorEntry} onClick={onOpenSelection}><Check size={14} /> 선택한 파일</button>
        {topNotice ? <span className={styles.topNotice} role="status">{topNotice}</span> : null}
        {rightTools}
        {searchStatus}
        {dropMessage ? <div className={styles.dropNotice} role="status"><span>{dropMessage}</span><button type="button" onClick={() => onOpenDroppedFolder ? void onOpenDroppedFolder() : recentFolders.refind()}>폴더 열기</button></div> : null}
        {!dropMessage && toolFailure ? <div className={styles.dropNotice} role="status"><span>{toolFailure.reason}</span><button type="button" onClick={toolFailure.retry}>다시 시도</button></div> : null}
      </div>
    </>
  );
}
