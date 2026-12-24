"use client";

import { FolderOpen, HardDrive, Star, Sparkles, X } from "lucide-react";
import { memo } from "react";
import type { RefObject } from "react";

import PhotoQualityJobProgressView from "@/components/photo-quality/PhotoQualityJobProgress";
import { BridgeFolderReadFailure, OliviaBridgeFolderTree, type FolderTreeProps } from "@/components/olivia-bridge/OliviaBridgeFolderTree";
import { bridgeFolderDisplayPath, bridgeFolderKey, type BridgeFolderTreeEntry } from "@/lib/photo-bridge/folderTree";
import type { BridgeSelectionView } from "@/lib/photo-bridge/labels";
import type { PhotoQualityFlag } from "@/lib/photo-quality/types";
import { NAS_STATE_LABEL, useSharedPhotoWorkerStatus } from "@/lib/remote-jobs/useSharedPhotoWorkerStatus";
import type { CustomerSelectionComparisonFilter } from "@/lib/select-gallery/customerBridge";
import { useOliviaBridgeNavigator } from "./useOliviaBridgeNavigator";
import styles from "./OliviaBridgeWorkspace.module.css";

export type BridgeWorkspaceFileFilter = "all" | "jpg" | "raw" | "sidecar" | BridgeSelectionView | "excluded";
export type BridgeWorkspaceQualityFilter = "all" | PhotoQualityFlag | "needs_review" | "normal";

type FilterItem = { key: BridgeWorkspaceFileFilter; label: string; count: number };

export const OliviaBridgeFolderPanel = memo(function OliviaBridgeFolderPanel({
  panelRef,
  compactOpen,
  onCloseCompact,
  root,
  tree,
  onPickLocal,
  onPickNas,
  retryFolderRead,
  fileFilters,
  selectionFilters,
  fileFilter,
  hasLabelFilters,
  onChooseFileFilter,
  galleryTitle,
  hasCustomerComparison,
  comparisonCounts,
  comparisonFilter,
  onComparisonFilterChange,
  hasLinkedQuality,
  jpgCount,
  qualityCounts,
  qualityFilter,
  onQualityFilterChange,
  qualityJob,
  qualityMessage,
  onStartQuality,
  onControlQuality,
}: {
  panelRef: RefObject<HTMLElement | null>;
  compactOpen: boolean;
  onCloseCompact: () => void;
  root: BridgeFolderTreeEntry | null;
  tree: Omit<FolderTreeProps, "isFavorite" | "onToggleFavorite">;
  onPickLocal: () => void;
  onPickNas: () => void;
  retryFolderRead?: () => void;
  fileFilters: FilterItem[];
  selectionFilters: FilterItem[];
  fileFilter: BridgeWorkspaceFileFilter;
  hasLabelFilters: boolean;
  onChooseFileFilter: (filter: BridgeWorkspaceFileFilter) => void;
  galleryTitle?: string;
  hasCustomerComparison: boolean;
  comparisonCounts: Record<CustomerSelectionComparisonFilter, number>;
  comparisonFilter: CustomerSelectionComparisonFilter;
  onComparisonFilterChange: (filter: CustomerSelectionComparisonFilter) => void;
  hasLinkedQuality: boolean;
  jpgCount: number;
  qualityCounts: Record<string, number>;
  qualityFilter: BridgeWorkspaceQualityFilter;
  onQualityFilterChange: (filter: BridgeWorkspaceQualityFilter) => void;
  qualityJob: Record<string, unknown> | null;
  qualityMessage: string;
  onStartQuality: () => void;
  onControlQuality: (action: "pause" | "resume" | "retry") => void;
}) {
  const qualityFilters: Array<[BridgeWorkspaceQualityFilter, string]> = [
    ["all", "전체 사진"],
    ["eyes_closed", "눈감음 의심"],
    ["face_too_dark", "얼굴 어두움 의심"],
    ["motion_blur", "흔들림 의심"],
    ["needs_review", "확인 필요"],
    ["normal", "정상"],
  ];
  const comparisonFilters: Array<[CustomerSelectionComparisonFilter, string]> = [
    ["all", "전체"],
    ["admin", "내 셀렉"],
    ["customer", "고객 셀렉"],
    ["common", "공통 셀렉"],
    ["admin-only", "나만 선택"],
    ["customer-only", "고객만 선택"],
  ];
  const rootKey = root ? bridgeFolderKey(root) : "";
  const rootPath = root ? (tree.catalog.listings[rootKey]?.displayPath ?? bridgeFolderDisplayPath(root)) : "";
  const rootCount = tree.folderTotals[rootKey];

  const navigator = useOliviaBridgeNavigator(root);
  // 맥스튜디오 내장 SSD 폴더는 NAS가 빠져 있어도 열 수 있어, 버튼은 맥스튜디오 연결로만 막는다.
  const { nasTone, workers } = useSharedPhotoWorkerStatus();
  const studioOnline = workers[0]?.online === true;
  const visibleFilters = ["all", "starred", "raw"].flatMap((key) => {
    const item = [...fileFilters, ...selectionFilters].find((filter) => filter.key === key);
    return item ? [item] : [];
  });
  return (
    <aside ref={panelRef} id="olivia-bridge-folder-panel" className={`${styles.folderPanel} ${styles.folderNavigator}`} data-compact-open={compactOpen ? "true" : "false"} tabIndex={-1} aria-label="네비게이터">
      <div>
        <div className={styles.panelTitle}>
          <span>네비게이터</span>
          {compactOpen ? <button type="button" className={styles.compactFilterClose} onClick={onCloseCompact} aria-label="필터 닫기"><X size={15} /></button> : null}
        </div>
      </div>
      <div className={styles.folderPanelScroll}>
        <div className={styles.filterList}>
          <small>위치</small>
          <button type="button" onClick={onPickLocal}><span><HardDrive size={13} /> MacBook / 외장 드라이브</span></button>
          <button type="button" data-nas-tone={nasTone} disabled={!studioOnline} onClick={onPickNas}><span><HardDrive size={13} /> NAS</span><b>{NAS_STATE_LABEL[nasTone]}</b></button>
          {navigator.locations.map(({ entry, disconnected }) => (
            <button key={bridgeFolderDisplayPath(entry)} type="button" disabled={disconnected || (entry.kind === "remote" && !studioOnline)} onClick={() => tree.onOpenFolder(entry)}>
              <span>{entry.name}</span>{disconnected || (entry.kind === "remote" && !studioOnline) ? <b>미연결</b> : null}
            </button>
          ))}
          <small>즐겨찾기</small>
          {navigator.favorites.map((entry) => <div key={bridgeFolderDisplayPath(entry)} className={styles.navigatorFavorite}>
            <button type="button" onClick={() => tree.onOpenFolder(entry)} title={bridgeFolderDisplayPath(entry)}>{entry.name}</button>
            <button type="button" className={styles.navigatorStar} aria-label={`${entry.name} 즐겨찾기 삭제`} aria-pressed="true" onClick={() => navigator.toggleFavorite(entry)}><Star size={13} /></button>
          </div>)}
          {navigator.error ? <p role="alert">{navigator.error}</p> : null}
          <small>폴더</small>
          {root ? <div className={styles.navigatorFavorite}>
            <button type="button" className={styles.rootFolder} title={rootPath} aria-current={tree.activePath === root.path ? "location" : undefined} onClick={() => tree.onOpenFolder(root)}>
              <FolderOpen size={15} /><span>{root.name}</span>{rootCount !== undefined ? <b>{rootCount.toLocaleString("ko-KR")}</b> : null}
            </button>
            <button type="button" className={styles.navigatorStar} aria-label={`${root.name} 즐겨찾기`} aria-pressed={navigator.isFavorite(root)} onClick={() => navigator.toggleFavorite(root)}><Star size={13} /></button>
          </div> : null}
        </div>
        {root ? <OliviaBridgeFolderTree key={rootKey} root={root} {...tree} isFavorite={navigator.isFavorite} onToggleFavorite={navigator.toggleFavorite} /> : null}
        {retryFolderRead ? <div className={styles.folderTreeStatus}><BridgeFolderReadFailure onRetry={retryFolderRead} /></div> : null}
        <div className={styles.filterList}>
          <small>보기</small>
          {visibleFilters.map((filter) => <button key={filter.key} type="button" className={!hasLabelFilters && fileFilter === filter.key ? styles.activeFilter : ""} onClick={() => onChooseFileFilter(filter.key)}>
            <span>{filter.key === "all" ? "모든 파일" : filter.key === "starred" ? "★ 별점 파일" : "RAW"}</span><b>{filter.count.toLocaleString("ko-KR")}</b>
          </button>)}
          <details className={styles.navigatorOptions}>
            <summary>셀렉 비교 · 품질 검사</summary>
          <small>고객 셀렉 비교{galleryTitle ? ` · ${galleryTitle}` : ""}</small>
          {comparisonFilters.map(([key, label]) => <button key={key} type="button" disabled={key !== "all" && !hasCustomerComparison} data-zero={comparisonCounts[key] === 0 ? "true" : undefined} className={comparisonFilter === key ? styles.activeFilter : ""} onClick={() => onComparisonFilterChange(key)}><span>{label}</span><b>{comparisonCounts[key].toLocaleString("ko-KR")}</b></button>)}
          <small>AI 품질 검사</small>
          {qualityFilters.map(([key, label]) => <button key={key} type="button" disabled={key !== "all" && !hasLinkedQuality} data-zero={key !== "all" && qualityCounts[key] === 0 ? "true" : undefined} className={qualityFilter === key ? styles.activeFilter : ""} onClick={() => onQualityFilterChange(key)}><span>{label}</span><b>{key === "all" ? jpgCount.toLocaleString("ko-KR") : qualityCounts[key].toLocaleString("ko-KR")}</b></button>)}
          {hasLinkedQuality ? <button type="button" disabled={["queued", "running", "paused"].includes(String(qualityJob?.status ?? ""))} onClick={onStartQuality}><span><Sparkles size={12} />{["queued", "running"].includes(String(qualityJob?.status ?? "")) ? "검사 진행 중" : qualityJob?.status === "paused" ? "검사 일시정지" : "AI 검사 시작"}</span><b>{qualityJob ? `${Number(qualityJob.completed_count ?? 0)}/${Number(qualityJob.total_count ?? 0)}` : ""}</b></button> : null}
          <PhotoQualityJobProgressView job={qualityJob} />
          {qualityJob && ["queued", "running"].includes(String(qualityJob.status ?? "")) ? <button type="button" onClick={() => onControlQuality("pause")}><span>검사 일시정지</span></button> : null}
          {qualityJob?.status === "paused" ? <button type="button" onClick={() => onControlQuality("resume")}><span>검사 계속</span></button> : null}
          {qualityJob && ["failed", "partial_failed"].includes(String(qualityJob.status ?? "")) ? <button type="button" onClick={() => onControlQuality("retry")}><span>실패 사진 재시도</span></button> : null}
          {qualityMessage ? <p>{qualityMessage}</p> : null}
          </details>
        </div>
      </div>
    </aside>
  );
});
