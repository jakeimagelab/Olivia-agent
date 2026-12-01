"use client";

import { FolderOpen, Sparkles, X } from "lucide-react";
import { memo, useCallback, useState } from "react";
import type { RefObject } from "react";

import PhotoQualityJobProgressView from "@/components/photo-quality/PhotoQualityJobProgress";
import { OliviaBridgeFolderTree } from "@/components/olivia-bridge/OliviaBridgeFolderTree";
import { bridgeFolderDisplayPath, type BridgeFolderTreeEntry } from "@/lib/photo-bridge/folderTree";
import type { BridgeSelectionView } from "@/lib/photo-bridge/labels";
import type { PhotoQualityFlag } from "@/lib/photo-quality/types";
import type { CustomerSelectionComparisonFilter } from "@/lib/select-gallery/customerBridge";
import styles from "./OliviaBridgeWorkspace.module.css";

export type BridgeWorkspaceFileFilter = "all" | "jpg" | "raw" | "sidecar" | BridgeSelectionView | "excluded";
export type BridgeWorkspaceQualityFilter = "all" | PhotoQualityFlag | "needs_review" | "normal";

type FilterItem = { key: BridgeWorkspaceFileFilter; label: string; count: number };

export const OliviaBridgeFolderPanel = memo(function OliviaBridgeFolderPanel({
  panelRef,
  compactOpen,
  onCloseCompact,
  root,
  rootCount,
  activePath,
  localScanId,
  includeNestedJpgs,
  canToggleNestedJpgs,
  nestedJpgCount,
  onNestedJpgsChange,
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
  folderImageCounts,
  onOpenFolder,
  selectedCount,
  labeledCount,
  excludedCount,
  thumbnailSize,
  thumbnailMin,
  thumbnailMax,
  thumbnailStep,
  onThumbnailSizeChange,
}: {
  panelRef: RefObject<HTMLElement | null>;
  compactOpen: boolean;
  onCloseCompact: () => void;
  root: BridgeFolderTreeEntry | null;
  rootCount: number;
  activePath: string;
  localScanId?: string;
  includeNestedJpgs: boolean;
  canToggleNestedJpgs: boolean;
  nestedJpgCount: number;
  onNestedJpgsChange: (checked: boolean) => void;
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
  folderImageCounts?: Record<string, number>;
  onOpenFolder: (folder: BridgeFolderTreeEntry) => void;
  selectedCount: number;
  labeledCount: number;
  excludedCount: number;
  thumbnailSize: number;
  thumbnailMin: number;
  thumbnailMax: number;
  thumbnailStep: number;
  onThumbnailSizeChange: (size: number) => void;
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
  const [resolvedRoot, setResolvedRoot] = useState<{ entry: BridgeFolderTreeEntry; path: string }>();
  const onRootPath = useCallback((entry: BridgeFolderTreeEntry, path: string) => setResolvedRoot({ entry, path }), []);
  const rootPath = root ? (resolvedRoot?.entry === root ? resolvedRoot.path : bridgeFolderDisplayPath(root)) : "";

  return (
    <aside ref={panelRef} id="olivia-bridge-folder-panel" className={`${styles.folderPanel} ${styles.folderNavigator}`} data-compact-open={compactOpen ? "true" : "false"} tabIndex={-1} aria-label="폴더와 파일 필터">
      <div>
        <div className={styles.panelTitle}>
          <span>폴더와 필터</span>
          {compactOpen ? <button type="button" className={styles.compactFilterClose} onClick={onCloseCompact} aria-label="필터 닫기"><X size={15} /></button> : null}
        </div>
        {root ? <button type="button" className={styles.rootFolder} title={rootPath} aria-current={activePath === root.path ? "location" : undefined} onClick={() => onOpenFolder(root)}>
          <FolderOpen size={17} />
          <span className={styles.rootFolderPath}><small>루트</small><strong>{rootPath}</strong></span>
          {activePath === root.path ? <b>{rootCount.toLocaleString("ko-KR")}</b> : null}
        </button> : null}
      </div>
      <div className={styles.folderPanelScroll}>
        <label className={styles.nestedJpgToggle}>
          <input type="checkbox" checked={includeNestedJpgs} disabled={!canToggleNestedJpgs} onChange={(event) => onNestedJpgsChange(event.currentTarget.checked)} />
          <span>하위 폴더 JPG 포함</span>
          {nestedJpgCount ? <b>{nestedJpgCount.toLocaleString("ko-KR")}</b> : null}
        </label>
        {root ? <OliviaBridgeFolderTree key={`${root.kind}:${root.path}`} root={root} activePath={activePath}
          localScanId={localScanId} folderImageCounts={folderImageCounts} onOpenFolder={onOpenFolder} onRootPath={onRootPath} /> : null}
        <div className={styles.filterList}>
          <small>파일 필터</small>
          {fileFilters.map((filter) => <button key={filter.key} type="button" data-zero={filter.count === 0 ? "true" : undefined} className={!hasLabelFilters && fileFilter === filter.key ? styles.activeFilter : ""} onClick={() => onChooseFileFilter(filter.key)}><span>{filter.label}</span><b>{filter.count.toLocaleString("ko-KR")}</b></button>)}
          <small>셀렉 보기</small>
          {selectionFilters.map((filter) => <button key={filter.key} type="button" data-zero={filter.count === 0 ? "true" : undefined} className={!hasLabelFilters && fileFilter === filter.key ? styles.activeFilter : ""} onClick={() => onChooseFileFilter(filter.key)}><span>{filter.label}</span><b>{filter.count.toLocaleString("ko-KR")}</b></button>)}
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
        </div>
      </div>
      <div className={styles.folderSummary}><span>선택 <b>{selectedCount}</b></span><span>레이블 <b>{labeledCount}</b></span><span>제외 <b>{excludedCount}</b></span></div>
      <label className={styles.folderThumbnailGauge} title="썸네일 크기">
        <span>썸네일 크기</span>
        <input type="range" min={thumbnailMin} max={thumbnailMax} step={thumbnailStep} value={thumbnailSize} onChange={(event) => onThumbnailSizeChange(Number(event.currentTarget.value))} aria-label="썸네일 크기" />
        <small>⌘ + / - 로도 조절</small>
      </label>
    </aside>
  );
});
