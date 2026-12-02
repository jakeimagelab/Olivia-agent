"use client";

import { memo, useLayoutEffect, useRef, type MouseEventHandler, type PointerEventHandler, type RefObject } from "react";
import { ArrowLeft, ArrowRight, ArrowUp, ChevronRight, CircleAlert, Folder, FolderOpen, Images, LayoutGrid, LoaderCircle, Maximize2, Minus, Plus, Search, X } from "lucide-react";

import { BridgePhotoCard, PlainFileCard } from "@/components/olivia-bridge/OliviaBridgeMedia";
import { useOliviaBridgeVirtualGrid } from "@/components/olivia-bridge/useOliviaBridgeVirtualGrid";
import type { useOliviaBridgeFolderNavigation } from "@/components/olivia-bridge/useOliviaBridgeFolderNavigation";
import type { BridgeFolderScan, BridgeJpgFile, BridgeJpgSortMode } from "@/lib/photo-bridge/bridgeFiles";
import type { BridgeVirtualLayout } from "@/lib/photo-bridge/gridWindow";
import type { BridgeColorLabels, BridgeLabelFilterCommand, BridgeLabelFilters } from "@/lib/photo-bridge/labels";
import type { BridgeLocalFolderView } from "@/lib/photo-bridge/localFolderView";
import { bridgeFolderDisplayPath, type BridgeFolderTreeEntry } from "@/lib/photo-bridge/folderTree";
import { normalizePhotoToolFileKey, type BridgeSelectionSource } from "@/lib/photo-bridge/toolLinkage";
import type { AdobeBridgeMark } from "@/lib/selectMatch/bridgeRating";
import type { PublicPhotoQualityResult } from "@/lib/photo-quality/types";
import styles from "./OliviaBridgeWorkspace.module.css";

export type OliviaBridgeCaptureMetadataState = {
  status: "idle" | "loading" | "ready" | "error";
  completed: number;
  total: number;
  fallbackCount: number;
};

type OliviaBridgeBrowserPanelProps = {
  activeFolderName?: string;
  filenameSearch: string;
  filenameSearchActive: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  visibleJpgs: readonly BridgeJpgFile[];
  centerFileCount: number;
  scan: BridgeFolderScan;
  scanStatus: "idle" | "restoring" | "loading" | "ready" | "error";
  scanError?: string;
  awaitingFolderScan: boolean;
  displayedFolderKey: string | null;
  navigation: Pick<ReturnType<typeof useOliviaBridgeFolderNavigation>,
    "crumbs" | "children" | "childrenPending" | "canGoUp" | "isLocalRoot" | "canGoBack" | "canGoForward" | "openBreadcrumb" | "openParent" | "moveHistory">;
  showParentHelp: boolean;
  onPickParentFolder: () => void;
  onOpenChild: (folder: BridgeFolderTreeEntry) => void;
  localView: BridgeLocalFolderView | null;
  virtualLayoutRef: RefObject<BridgeVirtualLayout | null>;
  visibleMarkIds: RefObject<readonly string[]>;
  onRetryFolderLoad: () => void;
  loadProgress: { received: number; total: number } | null;
  restoreTrailAvailable: boolean;
  restoreMessage: string;
  activeRatingFilterName: string | null;
  activeColorFilterName: string | null;
  labelFilters: BridgeLabelFilters;
  jpgSortMode: BridgeJpgSortMode;
  captureMetadataState: OliviaBridgeCaptureMetadataState;
  thumbnailSize: number;
  selectedIds: ReadonlySet<string>;
  customerSelectedIds: ReadonlySet<string>;
  customerRatings: Readonly<Record<string, number>>;
  focusedId: string | null;
  focusedPlainId: string | null;
  selectionSource: BridgeSelectionSource;
  adobeSelectedIds: ReadonlySet<string>;
  manualSelectedIds: ReadonlySet<string>;
  excludedIds: ReadonlySet<string>;
  effectiveRatings: Readonly<Record<string, number>>;
  effectiveColorLabels: BridgeColorLabels;
  qualityByBridgeId: Readonly<Record<string, PublicPhotoQualityResult>>;
  rawMarkByFileKey: ReadonlyMap<string, AdobeBridgeMark>;
  rawAdobeMarks: Readonly<Record<string, AdobeBridgeMark>>;
  showRaws: boolean;
  showSidecars: boolean;
  fileAreaRef: RefObject<HTMLDivElement | null>;
  marqueeRef: RefObject<HTMLDivElement | null>;
  onApplyLabelFilterCommand: (command: BridgeLabelFilterCommand) => void;
  onSortModeChange: (mode: BridgeJpgSortMode) => void;
  onOpenPreview: () => void;
  onFilenameSearchChange: (value: string) => void;
  onClearFilenameSearch: () => void;
  onResizeThumbnails: (direction: -1 | 1) => void;
  onRestoreLastFolder: () => void;
  onFileAreaClickCapture: MouseEventHandler<HTMLDivElement>;
  onFileAreaClick: MouseEventHandler<HTMLDivElement>;
  onFileAreaContextMenu: MouseEventHandler<HTMLDivElement>;
  onFileAreaPointerDown: PointerEventHandler<HTMLDivElement>;
  onFileAreaPointerMove: PointerEventHandler<HTMLDivElement>;
  onFileAreaPointerUp: PointerEventHandler<HTMLDivElement>;
  onFileAreaPointerCancel: PointerEventHandler<HTMLDivElement>;
  onFocusPlainFile: (fileId: string) => void;
};

export const OliviaBridgeBrowserPanel = memo(function OliviaBridgeBrowserPanel({
  activeFolderName,
  filenameSearch,
  filenameSearchActive,
  searchInputRef,
  visibleJpgs,
  centerFileCount,
  scan,
  scanStatus,
  scanError,
  awaitingFolderScan,
  displayedFolderKey,
  navigation,
  showParentHelp,
  onPickParentFolder,
  onOpenChild,
  localView,
  virtualLayoutRef,
  visibleMarkIds,
  onRetryFolderLoad,
  loadProgress,
  restoreTrailAvailable,
  restoreMessage,
  activeRatingFilterName,
  activeColorFilterName,
  labelFilters,
  jpgSortMode,
  captureMetadataState,
  thumbnailSize,
  selectedIds,
  customerSelectedIds,
  customerRatings,
  focusedId,
  focusedPlainId,
  selectionSource,
  adobeSelectedIds,
  manualSelectedIds,
  excludedIds,
  effectiveRatings,
  effectiveColorLabels,
  qualityByBridgeId,
  rawMarkByFileKey,
  rawAdobeMarks,
  showRaws,
  showSidecars,
  fileAreaRef,
  marqueeRef,
  onApplyLabelFilterCommand,
  onSortModeChange,
  onOpenPreview,
  onFilenameSearchChange,
  onClearFilenameSearch,
  onResizeThumbnails,
  onRestoreLastFolder,
  onFileAreaClickCapture,
  onFileAreaClick,
  onFileAreaContextMenu,
  onFileAreaPointerDown,
  onFileAreaPointerMove,
  onFileAreaPointerUp,
  onFileAreaPointerCancel,
  onFocusPlainFile,
}: OliviaBridgeBrowserPanelProps) {
  const { crumbs, children, childrenPending, canGoUp, isLocalRoot, canGoBack, canGoForward, openBreadcrumb, openParent, moveHistory } = navigation;
  const initialLoad = scanStatus === "loading" && !displayedFolderKey && !localView;
  const grid = useOliviaBridgeVirtualGrid({
    view: localView,
    photos: visibleJpgs,
    selectedIds,
    thumbnailSize,
    scanReady: scanStatus === "ready",
    fileAreaRef,
    layoutRef: virtualLayoutRef,
    visibleMarkIds,
    leadingFolderCount: children.length,
  });
  const remoteScrollPositions = useRef(new Map<string, number>());
  const remoteScrollKey = localView ? null : displayedFolderKey;
  useLayoutEffect(() => {
    const area = fileAreaRef.current;
    if (!area || !remoteScrollKey) return;
    const positions = remoteScrollPositions.current;
    area.scrollTop = positions.get(remoteScrollKey) ?? 0;
    const rememberScroll = () => positions.set(remoteScrollKey, area.scrollTop);
    area.addEventListener("scroll", rememberScroll, { passive: true });
    return () => area.removeEventListener("scroll", rememberScroll);
  }, [fileAreaRef, remoteScrollKey]);

  return <section id="olivia-bridge-file-panel" className={styles.browserPanel} aria-label="현재 폴더 파일">
    <div className={styles.browserHeader}>
      <div className={styles.browserTitle}>
        {crumbs.length ? <nav className={styles.folderNavigation} aria-label="폴더 이동">
          <div className={`${styles.thumbnailControls} ${styles.folderHistoryControls}`}>
            <button type="button" className={styles.folderParentButton} aria-label="상위 폴더" title="상위 폴더 (⌘↑)" aria-keyshortcuts="Meta+ArrowUp" aria-disabled={!canGoUp && !isLocalRoot} onClick={openParent}><ArrowUp size={14} aria-hidden="true" /><span>상위</span></button>
            <button type="button" aria-label="뒤로" title="뒤로 (⌘[)" aria-keyshortcuts="Meta+[" aria-disabled={!canGoBack} onClick={() => moveHistory(-1)}><ArrowLeft size={14} aria-hidden="true" /></button>
            <button type="button" aria-label="앞으로" title="앞으로 (⌘])" aria-keyshortcuts="Meta+]" aria-disabled={!canGoForward} onClick={() => moveHistory(1)}><ArrowRight size={14} aria-hidden="true" /></button>
          </div>
          <ol className={styles.folderBreadcrumbs} aria-label="현재 폴더 경로">
            {crumbs.map((crumb, index) => <li key={crumb.path}>
              {index > 0 ? <ChevronRight size={12} aria-hidden="true" /> : null}
              <button type="button" title={bridgeFolderDisplayPath(crumb)} aria-current={index === crumbs.length - 1 ? "location" : undefined} onClick={() => openBreadcrumb(index)}>{crumb.name}</button>
            </li>)}
          </ol>
        </nav> : <strong>{activeFolderName ?? "폴더 내용"}</strong>}
        <span>{filenameSearchActive ? `검색 ${visibleJpgs.length.toLocaleString("ko-KR")}장` : `${centerFileCount.toLocaleString("ko-KR")}개의 파일${scan.nestedJpgCount ? ` · 하위 JPG ${scan.nestedJpgCount.toLocaleString("ko-KR")}장` : ""}`}</span>
        {localView?.droppedFileCount !== undefined ? <span>파일이 든 폴더를 열려면 폴더째 끌어다 놓아 주세요.</span> : null}
        {activeRatingFilterName ? <button type="button" className={styles.filterChip} onClick={() => onApplyLabelFilterCommand({ kind: "rating", rating: labelFilters.rating! })}>{activeRatingFilterName}<X size={11} /></button> : null}
        {activeColorFilterName ? <button type="button" className={styles.filterChip} onClick={() => onApplyLabelFilterCommand({ kind: "color", label: labelFilters.color! })}>{activeColorFilterName}<X size={11} /></button> : null}
        {jpgSortMode === "capture" ? <span className={styles.captureMetadataStatus} role="status">{captureMetadataState.status === "loading" ? `촬영시각 ${captureMetadataState.completed.toLocaleString("ko-KR")}/${captureMetadataState.total.toLocaleString("ko-KR")}` : captureMetadataState.status === "error" ? "촬영시각 읽기 실패" : captureMetadataState.status === "ready" && captureMetadataState.fallbackCount ? `EXIF 없음 ${captureMetadataState.fallbackCount.toLocaleString("ko-KR")}장 · 수정시각 사용` : "EXIF 촬영순"}</span> : null}
      </div>
      <div className={styles.browserActions}>
        <div className={styles.photoSortControl} aria-label="사진 표시 순서">
          <span>정렬</span>
          <button type="button" data-active={jpgSortMode === "filename"} onClick={() => onSortModeChange("filename")}>파일명</button>
          <button type="button" data-active={jpgSortMode === "capture"} onClick={() => onSortModeChange("capture")}>촬영순</button>
        </div>
        <button type="button" className={styles.compactPreviewButton} onClick={onOpenPreview} aria-label="미리보기 열기"><Maximize2 size={15} /> 미리보기</button>
        <label className={styles.filenameSearch}>
          <Search size={13} aria-hidden="true" />
          <input ref={searchInputRef} type="search" value={filenameSearch} onChange={(event) => onFilenameSearchChange(event.currentTarget.value)} placeholder="파일명 검색" aria-label="파일명 검색" />
          {filenameSearch ? <button type="button" onClick={onClearFilenameSearch} aria-label="검색 지우기"><X size={12} /></button> : <kbd>⌘F</kbd>}
        </label>
        <div className={styles.thumbnailControls}><button type="button" onClick={() => onResizeThumbnails(-1)} aria-label="썸네일 작게"><Minus size={15} /></button><LayoutGrid size={16} aria-hidden="true" /><button type="button" onClick={() => onResizeThumbnails(1)} aria-label="썸네일 크게"><Plus size={15} /></button></div>
      </div>
    </div>

    <div className={styles.browserBody}>
      <div
        ref={fileAreaRef}
        className={styles.fileArea}
        data-bridge-virtual={localView ? "true" : undefined}
        tabIndex={localView ? -1 : undefined}
        inert={awaitingFolderScan}
        onClickCapture={onFileAreaClickCapture}
        onClick={onFileAreaClick}
        onContextMenu={onFileAreaContextMenu}
        onPointerDown={onFileAreaPointerDown}
        onPointerMove={onFileAreaPointerMove}
        onPointerUp={onFileAreaPointerUp}
        onPointerCancel={onFileAreaPointerCancel}
      >
        <div ref={marqueeRef} className={styles.selectionMarquee} aria-hidden="true" />
        {scanStatus === "idle" ? <div className={styles.emptyState}><FolderOpen size={34} /><strong>{restoreTrailAvailable ? "지난 작업 폴더를 다시 열까요?" : "촬영 폴더를 선택해 주세요"}</strong><p>{restoreMessage || "JPG는 썸네일로, RAW와 사이드카는 파일 정보로 표시합니다."}</p>{restoreTrailAvailable ? <div className={styles.restoreActions}><button type="button" onClick={onRestoreLastFolder}>지난 폴더 다시 열기</button></div> : null}</div> : null}
        {scanStatus === "restoring" ? <div className={styles.emptyState}><LoaderCircle className={styles.spin} size={30} /><strong>지난 작업 폴더를 확인하는 중입니다</strong><p>권한이 유지되어 있으면 마지막 폴더를 그대로 엽니다.</p></div> : null}
        {initialLoad ? <div className={styles.emptyState}><LoaderCircle className={styles.spin} size={30} /><strong>폴더를 읽는 중입니다</strong><p>화면에 필요한 JPG부터 썸네일을 만듭니다.</p></div> : null}
        {children.length ? <div className={`${styles.thumbnailGrid} ${styles.childFolderGrid}`} style={{
          gridTemplateColumns: `repeat(auto-fill, minmax(min(${thumbnailSize}px, 100%), 1fr))`,
        }}>
          {children.map((folder) => <button
            type="button"
            className={`${styles.thumbnailCard} ${styles.childFolderCard}`}
            key={folder.path}
            data-bridge-folder-path={folder.path}
            title={`${folder.name} · 두 번 클릭하여 열기 (⌘↓)`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => { event.stopPropagation(); event.currentTarget.focus({ preventScroll: true }); }}
            onDoubleClick={() => onOpenChild(folder)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              onOpenChild(folder);
            }}
          >
            <span className={styles.thumbnailMedia}><Folder size={32} aria-hidden="true" /></span>
            <span className={styles.photoName}>{folder.name}</span>
          </button>)}
        </div> : null}
        <div ref={grid.gridRef} data-bridge-thumbnail-grid data-bridge-columns={grid.columns} className={styles.thumbnailGrid} hidden={!visibleJpgs.length} style={{
          gridTemplateColumns: `repeat(${grid.columns ?? "auto-fill"}, minmax(${thumbnailSize}px, 1fr))`,
          gridTemplateRows: localView ? grid.rowHeights.map((height) => `${height}px`).join(" ") : undefined,
          paddingTop: localView ? grid.paddingTop : undefined,
          paddingBottom: localView ? grid.paddingBottom : undefined,
        }}>
          {localView ? [0, 1, 2, 3].map((kind) => <div
            key={kind}
            data-bridge-thumb-probe
            aria-hidden="true"
            className={`${styles.thumbnailCard} ${styles.thumbnailProbe} ${kind % 2 ? styles.manualSelected : ""}`}
          >
            <div className={styles.thumbnailMedia} />
            <span className={styles.photoName}>JPG</span>
            {kind >= 2 ? <span className={styles.photoPath}>폴더</span> : null}
          </div>) : null}
          {grid.photos.map((photo, index) => {
            const selected = selectedIds.has(photo.id);
            return <BridgePhotoCard
              key={localView ? `${localView.id}:${photo.id}` : photo.id}
              photo={photo}
              selected={selected}
              customerSelected={customerSelectedIds.has(photo.id)}
              customerRating={customerRatings[photo.id] ?? 0}
              focused={focusedId === photo.id}
              adobeSelected={selectionSource !== "olivia" && selected && adobeSelectedIds.has(photo.id)}
              manualSelected={selectionSource !== "adobe" && selected && manualSelectedIds.has(photo.id)}
              excluded={excludedIds.has(photo.id)}
              rating={effectiveRatings[photo.id] ?? 0}
              colorLabel={effectiveColorLabels[photo.id]}
              quality={qualityByBridgeId[photo.id]}
              rawMark={rawMarkByFileKey.get(normalizePhotoToolFileKey(photo.name))}
              thumbnailPriority={localView ? grid.priority(index) : undefined}
              onThumbnailShown={localView?.diagnostics.firstThumbnail}
            />;
          })}
        </div>
        {showRaws && scan.raws.length ? <section className={styles.plainFileSection}><header><strong>RAW</strong><span>미리보기 없이 형식과 파일명만 표시</span></header><div>{scan.raws.map((file) => <PlainFileCard key={file.id} file={file} mark={rawAdobeMarks[file.id]} active={focusedPlainId === file.id} onClick={() => onFocusPlainFile(file.id)} />)}</div></section> : null}
        {showSidecars && scan.sidecars.length ? <section className={styles.plainFileSection}><header><strong>사이드카</strong><span>원본과 함께 유지되는 설정 파일</span></header><div>{scan.sidecars.map((file) => <PlainFileCard key={file.id} file={file} active={focusedPlainId === file.id} onClick={() => onFocusPlainFile(file.id)} />)}</div></section> : null}
        {!childrenPending && !children.length && !visibleJpgs.length && (!showRaws || !scan.raws.length) && (!showSidecars || !scan.sidecars.length) && scanStatus === "ready" ? <div className={styles.noPhotos}><Images size={27} /><span>이 조건에 맞는 파일이 없습니다.</span></div> : null}
      </div>
      {showParentHelp ? <div className={`${styles.incrementalLoading} ${styles.browserLoadAction}`} role="status"><span>브라우저 보안상 열린 폴더 위로는 이동할 수 없습니다. 상위 폴더를 다시 선택해 주세요.</span><button type="button" onClick={onPickParentFolder}>상위 폴더 선택</button></div> : null}
      {scanStatus === "loading" && !initialLoad && !showParentHelp ? <div className={styles.incrementalLoading} role="status"><LoaderCircle className={styles.spin} size={13} />{loadProgress ? `NAS 사진을 불러오는 중 · ${loadProgress.received.toLocaleString("ko-KR")}/${loadProgress.total.toLocaleString("ko-KR")}장` : "폴더를 읽는 중…"}</div> : null}
      {scanStatus === "error" && !showParentHelp ? <div className={`${styles.incrementalLoading} ${styles.browserLoadAction}`} role="alert"><CircleAlert size={14} /><span>{scanError || "폴더를 읽지 못했습니다."}</span><button type="button" onClick={onRetryFolderLoad}>다시 시도</button></div> : null}
    </div>
  </section>;
});
