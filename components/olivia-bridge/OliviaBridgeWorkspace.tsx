"use client";

import { readBridgeChatTask } from "@/lib/photo-bridge/chatPhotoTask";
import { reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import { readBridgeFolderHandle, queryBridgeFolderTrailPermission, type BridgeFolderTrailItem } from "@/lib/photo-bridge/recentFolder";
import { LayoutGrid, ScanText, Search } from "lucide-react";
import { useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";

import { BridgePaneDivider } from "@/components/olivia-bridge/OliviaBridgePaneDivider";
import {
  OliviaBridgeActionBar,
  type BridgeToolKey as ToolKey,
} from "@/components/olivia-bridge/OliviaBridgeActionBar";
import {
  OliviaBridgeFolderPanel,
} from "@/components/olivia-bridge/OliviaBridgeFolderPanel";
import { OliviaBridgePreviewPanel } from "@/components/olivia-bridge/OliviaBridgePreviewPanel";
import { OliviaBridgeBrowserPanel } from "@/components/olivia-bridge/OliviaBridgeBrowserPanel";
import { useOliviaBridgeSceneAnalysis } from "@/components/olivia-bridge/useOliviaBridgeSceneAnalysis";
import { useOliviaBridgeRemoteVisibleThumbnails } from "@/components/olivia-bridge/useOliviaBridgeRemoteVisibleThumbnails";
import { useOliviaBridgeAdobeMarks } from "@/components/olivia-bridge/useOliviaBridgeAdobeMarks";
import { useOliviaBridgeCaptureMetadata } from "@/components/olivia-bridge/useOliviaBridgeCaptureMetadata";
import { useOliviaBridgePersonSelectionImport } from "@/components/olivia-bridge/useOliviaBridgePersonSelectionImport";
import { useOliviaBridgeCustomerSelectionImport } from "@/components/olivia-bridge/useOliviaBridgeCustomerSelectionImport";
import { useOliviaBridgeFolderCounts } from "@/components/olivia-bridge/useOliviaBridgeFolderCounts";
import { useOliviaBridgeFolderCatalog } from "@/components/olivia-bridge/useOliviaBridgeFolderCatalog";
import { useOliviaBridgeMarqueeSelection } from "@/components/olivia-bridge/useOliviaBridgeMarqueeSelection";
import { useOliviaBridgeSelectionReview } from "@/components/olivia-bridge/useOliviaBridgeSelectionReview";
import { useOliviaBridgeSelectionLabels } from "@/components/olivia-bridge/useOliviaBridgeSelectionLabels";
import { isTypingTarget, useOliviaBridgeKeyboard } from "@/components/olivia-bridge/useOliviaBridgeKeyboard";
import { useOliviaBridgeFolderRestore } from "@/components/olivia-bridge/useOliviaBridgeFolderRestore";
import { useOliviaBridgePhotoNavigation } from "@/components/olivia-bridge/useOliviaBridgePhotoNavigation";
import { useOliviaBridgeVisibleFiles } from "@/components/olivia-bridge/useOliviaBridgeVisibleFiles";
import { useOliviaBridgeSelectionState } from "@/components/olivia-bridge/useOliviaBridgeSelectionState";
import { useOliviaBridgeFolderLoading } from "@/components/olivia-bridge/useOliviaBridgeFolderLoading";
import { useOliviaBridgeLocalOpen } from "@/components/olivia-bridge/useOliviaBridgeLocalOpen";
import { rememberBridgeRecentNasFolder, useOliviaBridgeNasLink } from "@/components/olivia-bridge/useOliviaBridgeNasLink";
import { useOliviaBridgeFolderActions } from "@/components/olivia-bridge/useOliviaBridgeFolderActions";
import { useOliviaBridgeSharedSelection } from "@/components/olivia-bridge/useOliviaBridgeSharedSelection";
import {
  bridgeSelectionPaths, localBridgeSelectionKey, nasBridgeSelectionKey,
  projectBridgeSelectionSnapshot, restoreBridgeSelectionSnapshot, type BridgeSelectionSnapshot,
} from "@/lib/photo-bridge/sharedSelection";
import { projectBridgeRatingsByName } from "@/lib/photo-bridge/selectionProjection";
import { useOliviaBridgeWorkspaceSync } from "@/components/olivia-bridge/useOliviaBridgeWorkspaceSync";
import { useOliviaBridgeFilters } from "@/components/olivia-bridge/useOliviaBridgeFilters";
import { useOliviaBridgeOcrSearch } from "@/components/olivia-bridge/useOliviaBridgeOcrSearch";
import { OliviaBridgeOcrSearchField, OliviaBridgeOcrSearchStatus } from "@/components/olivia-bridge/OliviaBridgeOcrSearch";
import { useOliviaBridgeSceneReviewModel } from "@/components/olivia-bridge/useOliviaBridgeSceneReviewModel";
import { useOliviaBridgeSelectionSummary } from "@/components/olivia-bridge/useOliviaBridgeSelectionSummary";
import { useOliviaBridgeUiState } from "@/components/olivia-bridge/useOliviaBridgeUiState";
import { useOliviaBridgeFolderNavigation } from "@/components/olivia-bridge/useOliviaBridgeFolderNavigation";
import { useOliviaBridgeFolderSession } from "@/components/olivia-bridge/useOliviaBridgeFolderSession";
import { useOliviaBridgePreviewNavigation } from "@/components/olivia-bridge/useOliviaBridgePreviewNavigation";
import { useOliviaBridgeSelectionActions } from "@/components/olivia-bridge/useOliviaBridgeSelectionActions";
import {
  useOliviaBridgeEffectiveMarks,
  useOliviaBridgeRatingPublisher,
} from "@/components/olivia-bridge/useOliviaBridgeMarkSync";
import { OliviaBridgeViewLayer } from "@/components/olivia-bridge/OliviaBridgeViewLayer";
import { bridgePhotoToolHref, type BridgeStandaloneTool } from "@/lib/photo-bridge/photoToolLink";
import type { BridgeToolCommand } from "@/lib/photo-bridge/toolShortcuts";
import { useOliviaDesktopStore } from "@/lib/store/useOliviaDesktopStore";
import { stageStandaloneBridgePlan } from "@/lib/photo-bridge/photoToolHandoff";
import type { BridgeClassificationPlan } from "@/lib/photo-bridge/classificationPlan";
import { parentRemoteNasPath } from "@/lib/remote-nas/path";
import { OliviaBridgeTopBars } from "@/components/olivia-bridge/OliviaBridgeTopBars";
import type { BridgeJpgFile, BridgeJpgSortMode } from "@/lib/photo-bridge/bridgeFiles";
import { BRIDGE_FILE_ACTION_LIMIT, isBridgeActionFile, type BridgeFileAction } from "@/lib/photo-bridge/fileActions";
import { rememberBridgePhotoToolFiles } from "@/lib/photo-bridge/photoToolFileScope";
import { OliviaBridgePhotoMenu, type BridgePhotoContext } from "./OliviaBridgePhotoMenu";
import { useOliviaBridgeFileActions } from "./OliviaBridgeFileActions";
import { bridgeFolderKey, bridgeLocalFolderEntry, bridgeRemoteFolderEntry, type BridgeFolderTreeEntry } from "@/lib/photo-bridge/folderTree";
import type { BridgeVirtualLayout } from "@/lib/photo-bridge/gridWindow";
import { hasActiveBridgeLabelFilters } from "@/lib/photo-bridge/labels";
import type { BridgeLocalFolderView } from "@/lib/photo-bridge/localFolderView";
import {
  normalizePhotoToolFileKey,
} from "@/lib/photo-bridge/toolLinkage";
import { usePhotoStudioExecution } from "@/components/photo-workspace/PhotoStudioExecutionContext";
import { usePhotoToolProgress } from "@/components/photo-workspace/usePhotoToolProgress";
import { useDesktopWindowMode, useDesktopWindowRoute } from "@/lib/desktopWindowContext";
import { useDesktopAppLauncher } from "@/components/olivia-os/useDesktopAppLauncher";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";
import styles from "./OliviaBridgeWorkspace.module.css";

const THUMBNAIL_SIZE_MIN = 96;
const THUMBNAIL_SIZE_MAX = 240;
const THUMBNAIL_SIZE_STEP = 18;
const THUMBNAIL_SIZE_DEFAULT = 156;
const SCENE_PROGRESS_TARGET = { id: "bridge-scene-review", returnPath: "/olivia-bridge" };

export default function OliviaBridgeWorkspace({
  clientId,
  workflowRunId,
}: {
  clientId?: string;
  workflowRunId?: string;
} = {}) {
  const sp = useSearchParams();
  const desktopWindowMode = useDesktopWindowMode();
  const bridgeWindowActive = useOliviaDesktopStore((state) => state.activeWindowId === "olivia-bridge");
  const bridgeActive = !desktopWindowMode || bridgeWindowActive;
  const launchApp = useDesktopAppLauncher();
  const { routeHref } = useDesktopWindowRoute();
  const {
    workerPresence,
    setCurrentLocalFolder,
    setRawMatchDefaultFolder,
    setRawMatchFolderCandidates,
    selectedJpgNames,
    setSelectedJpgNames,
    setSelectedJpgFiles,
    jpgRatingsByName,
    setJpgRatingsByName,
    setJpgColorLabelsByName,
    setRawMatchFolderPath,
    setExecutionMode,
    photoDepartmentResolution,
    setPhotoDepartmentResolution,
  } = usePhotoStudioExecution();
  const {
    breadcrumbs,
    setBreadcrumbs,
    remoteFolder,
    setRemoteFolder,
    scan,
    setScan,
    scanStatus,
    setScanStatus,
    remoteLoadProgress,
    setRemoteLoadProgress,
    includeNestedJpgs,
    setIncludeNestedJpgs,
    restoreTrail,
    setRestoreTrail,
    restoreMessage,
    setRestoreMessage,
    activeFolder,
    folderPath,
    folderPathSegments,
    folderSelectionSourceKey,
    activeFolderName,
    hasActiveFolder,
  } = useOliviaBridgeFolderSession();
  const [remoteRoot, setRemoteRoot] = useState<RemoteNasSelection | null>(null);
  const remoteTreeRoot = remoteFolder ? (remoteRoot ?? remoteFolder) : null;
  const localRoot = breadcrumbs[0];
  const folderTreeRoot = useMemo(() => {
    if (remoteTreeRoot) return bridgeRemoteFolderEntry(remoteTreeRoot);
    return localRoot ? bridgeLocalFolderEntry([localRoot]) : null;
  }, [localRoot, remoteTreeRoot]);
  const displayedFolder = useMemo(() => remoteFolder ? bridgeRemoteFolderEntry(remoteFolder) : bridgeLocalFolderEntry(breadcrumbs), [breadcrumbs, remoteFolder]);
  const displayedFolderKey = displayedFolder ? bridgeFolderKey(displayedFolder) : null;
  const folderCatalog = useOliviaBridgeFolderCatalog();
  const {
    selectedIds,
    manualSelectedIdsRef,
    manualRemovedIdsRef,
    adobeSelectedIdsRef,
    selectionSource,
    selectionSourceRef,
    commitSelectedIds,
    setSelectedIds,
    activateSelectionSource,
    resetSelectionState,
    restoreSelectionState,
  } = useOliviaBridgeSelectionState({
    jpgs: scan.jpgs,
    selectedJpgNames,
    setSelectedJpgNames,
    setSelectedJpgFiles,
  });
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [photoMenu, setPhotoMenu] = useState<BridgePhotoContext | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [toolKey, setToolKey] = useState<ToolKey>();
  const [sceneReviewOpen, setSceneReviewOpen] = useState(false);
  const loadedChatFolder = useRef<string | undefined>(undefined);
  const openedChatReview = useRef<string | undefined>(undefined);
  const [thumbnailSize, setThumbnailSize] = useState(THUMBNAIL_SIZE_DEFAULT);
  const [localView, setLocalView] = useState<BridgeLocalFolderView | null>(null);
  const [toolFailure, setToolFailure] = useState<{ key: ToolKey | BridgeStandaloneTool; folderId: string | undefined; reason: string } | null>(null);
  const launchRequest = useRef(0);
  const sceneHandoff = useRef<Promise<string> | null>(null);
  const [jpgSortMode, setJpgSortMode] = useState<BridgeJpgSortMode>("filename");
  const [focusedPlainId, setFocusedPlainId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const selectionReviewStart = useRef<{ focusedId: string | null; focusedPlainId: string | null; anchorId: string | null; scrollTop: number } | null>(null);
  const workspaceRef = useRef<HTMLElement>(null);
  const folderPanelRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const compactFilterButtonRef = useRef<HTMLButtonElement>(null);
  const previewPanelRef = useRef<HTMLElement>(null);
  const virtualLayoutRef = useRef<BridgeVirtualLayout | null>(null);
  const visibleMarkIds = useRef<readonly string[]>([]);
  const requestRemoteVisible = useOliviaBridgeRemoteVisibleThumbnails(remoteFolder?.path, scan, setScan);
  const {
    topNotice,
    showTopNotice,
    showAdobeSelectionNotice,
    previewSize,
    setPreviewSize,
    fullscreenPreviewOpen,
    setFullscreenPreviewOpen,
    closeFullscreenPreview,
    previewTab,
    setPreviewTab,
    compactPreviewOpen,
    openCompactPreview,
    closeCompactPreview,
    openSelectionPreview,
    floatingWindowRectsRef,
    updateFloatingWindowRect,
  } = useOliviaBridgeUiState({ rootRef });

  const {
    ratings,
    setRatings,
    ratingEdits,
    setRatingEdits,
    colorLabels,
    setColorLabels,
    excludedIds,
    setExcludedIds,
    ratingsRef,
    ratingEditsRef,
    applyRating,
    applyColorLabel,
    clearColorLabels,
    toggleExcluded,
  } = useOliviaBridgeSelectionLabels({
    jpgs: scan.jpgs,
    selectedIds,
    focusedId,
    setJpgRatingsByName,
  });
  const folderJpgCounts = useMemo(() => {
    if (!scan.folderImageCounts) return undefined;
    const counts = Object.fromEntries(Object.keys(scan.folderImageCounts).map((name) => [name, 0]));
    for (const jpg of scan.jpgs) {
      const directory = jpg.relativeDirectory.split("/")[0]?.normalize("NFC");
      if (directory && Object.hasOwn(counts, directory)) counts[directory] += 1;
    }
    return counts;
  }, [scan.folderImageCounts, scan.jpgs]);
  const { folderImageCounts, folderTotals, countExpandedFolder } = useOliviaBridgeFolderCounts(
    displayedFolderKey, scan.jpgs.length, folderJpgCounts, scanStatus === "ready",
  );
  const captureMetadataState = useOliviaBridgeCaptureMetadata({
    jpgSortMode,
    remotePath: remoteFolder?.path,
    scanStatus,
    scan,
    setScan,
  });
  const {
    personSelectDialogOpen,
    personSelectEvents,
    personSelectEventsLoading,
    personSelectImportingId,
    personSelectError,
    personSelectResult,
    loadPersonSelectEvents,
    closePersonSelectImport,
    importPersonSelectEvent,
    chooseAnotherPersonSelect,
  } = useOliviaBridgePersonSelectionImport({
    hasActiveFolder,
    scanStatus,
    jpgs: scan.jpgs,
    manualSelectedIdsRef,
    workspaceRef: rootRef,
    setSelectedJpgNames,
  });
  const {
    gallerySelectDialogOpen,
    selectGalleries,
    sharedSelectProjects,
    selectGalleriesLoading,
    gallerySelectImportingId,
    gallerySelectError,
    galleryCustomerResult,
    customerSelectedIds,
    customerRatings,
    customerNotes,
    comparisonFilter,
    setComparisonFilter,
    qualityByBridgeId,
    qualityJob,
    qualityMessage,
    loadSelectGalleries,
    closeGallerySelectImport,
    chooseAnotherGallerySelection,
    importGalleryCustomerSelection,
    importSharedProjectSelection,
    startLinkedQualityAnalysis,
    controlLinkedQualityAnalysis,
  } = useOliviaBridgeCustomerSelectionImport({
    hasActiveFolder,
    scanStatus,
    jpgs: scan.jpgs,
    folderPath,
    activeFolderName,
    remoteFolder,
    workspaceRef: rootRef,
  });
  const resetComparisonFilter = useCallback(() => setComparisonFilter("all"), [setComparisonFilter]);
  const {
    fileFilter,
    setFileFilter,
    labelFilters,
    setLabelFilters,
    filenameSearch,
    setFilenameSearch,
    clearFilenameSearch,
    qualityFilter,
    setQualityFilter,
    compactFiltersOpen,
    openCompactFilters,
    closeCompactFilters,
    applyLabelFilterCommand,
    chooseFileFilter,
    handleSearchFilterShortcut,
  } = useOliviaBridgeFilters({
    active: bridgeActive,
    searchInputRef,
    compactFilterButtonRef,
    folderPanelRef,
    fullscreenPreviewOpen,
    closeFullscreenPreview,
    resetComparisonFilter,
  });
  const { publishRatingsForSource, rememberPublishedRatings } = useOliviaBridgeRatingPublisher({
    jpgs: scan.jpgs,
    selectionSource,
    jpgRatingsByName,
    loadingLocalFolder: Boolean(localView && scanStatus === "loading"),
    setJpgRatingsByName,
    setRatings,
    ratingsRef,
    ratingEditsRef,
  });

  const {
    adobeRatings,
    adobeColorLabels,
    rawAdobeMarks,
    adobeSelectionLoading,
    adobeMarkStatus,
    resetAdobeMarks,
    restoreAdobeMarks,
    syncAdobeBridgeSelection,
    localMarksReady,
    remoteMarksReady,
  } = useOliviaBridgeAdobeMarks({
    localView,
    visibleMarkIds,
    remoteFolder,
    scan,
    scanStatus,
    selectionSource,
    selectionSourceRef,
    manualSelectedIdsRef,
    commitSelectedIds,
    publishRatingsForSource,
  });
  const {
    sceneState,
    departmentLoading,
    departmentError,
    departmentPickerOpen,
    chooseDepartment,
    retrySceneAnalysis,
    openDepartmentPicker,
    closeDepartmentPicker,
    reportScenePlanError,
  } = useOliviaBridgeSceneAnalysis({
    enabled: sceneReviewOpen,
    hasActiveFolder,
    scanStatus,
    jpgs: scan.jpgs,
    remotePath: remoteFolder?.path,
    folderPath,
    folderPathSegments,
    clientId,
    workflowRunId,
    setDepartmentResolution: setPhotoDepartmentResolution,
  });
  usePhotoToolProgress("분류 검토", sceneState.status === "running", sceneState.completed, sceneState.total, sceneState.stage, SCENE_PROGRESS_TARGET);
  const { effectiveRatings, effectiveColorLabels } = useOliviaBridgeEffectiveMarks({
    jpgs: scan.jpgs,
    selectionSource,
    ratings,
    adobeRatings,
    ratingEdits,
    colorLabels,
    adobeColorLabels,
    setJpgColorLabelsByName,
  });
  const rawMarkByFileKey = useMemo(() => new Map(scan.raws.flatMap((raw) => {
    const mark = rawAdobeMarks[raw.id];
    return mark ? [[normalizePhotoToolFileKey(raw.name), mark] as const] : [];
  })), [rawAdobeMarks, scan.raws]);
  const {
    selectedNames,
    selectedPhotos,
    adobeSelectedCount,
    manualSelectedCount,
    commonSelectedRating,
    commonSelectedColor,
    selectedRatingMixed,
    selectedColorMixed,
    allSelectedExcluded,
    fileFilters,
    selectionFilters,
    activeRatingFilterName,
    activeColorFilterName,
  } = useOliviaBridgeSelectionSummary({
    jpgs: scan.jpgs,
    rawCount: scan.raws.length,
    sidecarCount: scan.sidecars.length,
    selectedIds,
    ratings: effectiveRatings,
    colorLabels: effectiveColorLabels,
    excludedIds,
    selectionSource,
    adobeSelectedIds: adobeSelectedIdsRef.current,
    manualSelectedIds: manualSelectedIdsRef.current,
    labelFilters,
  });
  const hasLabelFilters = hasActiveBridgeLabelFilters(labelFilters);
  const ocrScopeKey = !remoteFolder && scanStatus === "ready" ? localView?.id ?? null : null;
  const ocr = useOliviaBridgeOcrSearch({
    scopeKey: ocrScopeKey,
    folderKey: localView?.cacheIdentity ?? ocrScopeKey,
    photos: scan.jpgs,
  });
  const ocrDisabledReason = remoteFolder ? "Finder에 연결된 NAS 폴더를 Bridge로 끌어 놓으면 OCR을 사용할 수 있습니다."
    : !hasActiveFolder ? "폴더를 먼저 열어 주세요."
      : scanStatus === "error" ? "폴더를 다시 열어 주세요."
        : !ocrScopeKey ? "폴더 목록을 읽는 중입니다."
          : !scan.jpgs.length ? "이 폴더에 JPG가 없습니다." : undefined;
  const {
    filenameSearchTokens,
    visibleJpgs,
    visiblePhotoById,
    comparisonCounts,
    qualityCounts,
    showRaws,
    showSidecars,
    focusedIndex,
    focusedPhoto,
    visiblePlainFiles,
    focusedPlainFile,
  } = useOliviaBridgeVisibleFiles({
    scan,
    jpgSortMode,
    preserveScanOrder: Boolean(localView && (scanStatus === "loading" || (localView.directory && jpgSortMode === "filename"))),
    fileFilter,
    labelFilters,
    filenameSearch: ocr.enabled ? "" : filenameSearch,
    ocrMatches: ocr.result?.matches,
    effectiveRatings,
    effectiveColorLabels,
    excludedIds,
    qualityByBridgeId,
    qualityFilter,
    comparisonFilter,
    selectedIds,
    customerSelectedIds,
    focusedId,
    focusedPlainId,
  });
  const commitMarqueeSelection = useCallback((selection: Set<string>, focusedPhotoId: string | null) => {
    setSelectedIds(selection);
    setFocusedId(focusedPhotoId);
    setAnchorId(focusedPhotoId);
    setPreviewSize(undefined);
  }, [setPreviewSize, setSelectedIds]);

  const {
    fileAreaRef,
    marqueeRef,
    suppressThumbnailClickRef,
    handleFileAreaPointerDown,
    handleFileAreaPointerMove,
    handleFileAreaPointerUp,
    handleFileAreaPointerCancel,
  } = useOliviaBridgeMarqueeSelection({
    selectedIds,
    visibleJpgs,
    virtualLayoutRef,
    onCommit: commitMarqueeSelection,
  });

  const {
    selectionReviewOpen,
    reviewRemoved,
    reviewPhotos,
    resolvedReviewActiveId,
    reviewActiveIndex,
    reviewActivePhoto,
    focusReviewPhoto,
    openSelectionReview,
    closeSelectionReview: exitSelectionReview,
    moveReview,
    removeReviewPhoto,
    restoreReviewPhoto,
  } = useOliviaBridgeSelectionReview({
    jpgs: scan.jpgs,
    jpgSortMode,
    selectedIds,
    focusedId,
    selectionSourceRef,
    manualSelectedIdsRef,
    adobeSelectedIdsRef,
    workspaceRef: rootRef,
    setSelectedIds,
    setFocusedId,
    setFocusedPlainId,
    setAnchorId,
    setPreviewSize,
    showAdobeSelectionNotice,
  });

  const { loadDirectory, loadRemoteDirectory, retryFolderLoad, getFolderLoadGeneration, awaitingFolderScan } = useOliviaBridgeFolderLoading({
    includeNestedJpgs,
    localRoot: localRoot?.handle ?? null,
    selectionSourceRef,
    setIncludeNestedJpgs,
    rootRef,
    setRemoteLoadProgress,
    setExecutionMode,
    setScanStatus,
    setToolKey,
    setSceneReviewOpen,
    resetSelectionState,
    setRatings,
    setRatingEdits,
    setColorLabels,
    setExcludedIds,
    setScan,
    setRemoteFolder,
    setBreadcrumbs,
    setRestoreTrail,
    setRestoreMessage,
    resetAdobeMarks,
    setAnchorId,
    setFocusedId,
    setPreviewSize,
    setFileFilter,
    setCurrentLocalFolder,
    setRawMatchFolderPath,
    setRawMatchDefaultFolder,
    setRawMatchFolderCandidates,
    setJpgRatingsByName,
    setJpgColorLabelsByName,
    rememberPublishedRatings,
  }, setLocalView);
  const openRemoteRoot = useCallback((selection: RemoteNasSelection, onActivate?: () => void) => {
    return loadRemoteDirectory(selection, () => {
      setRemoteRoot(selection);
      onActivate?.();
    });
  }, [loadRemoteDirectory]);

  const {
    folderSourceOpen,
    nasPickerOpen,
    localFolderPickerError,
    localFolderPickerBusy,
    rawRootPromptOpen,
    rawRootPromptError,
    changeNestedJpgVisibility,
    openFolderSourceChooser,
    closeFolderSourceChooser,
    pickLocalFolder,
    pickNasFolder,
    pickRawSearchRoot,
    closeRawRootPrompt,
    openRawMatchWithCurrentScope,
    cancelNasPicker,
    selectNasFolder,
    closeFolderDialogs,
  } = useOliviaBridgeFolderActions({
    activeFolder,
    activeFolderName,
    breadcrumbs,
    rootRef,
    loadDirectory,
    loadRemoteDirectory: openRemoteRoot,
    setIncludeNestedJpgs,
    setBreadcrumbs,
    setRawMatchFolderPath,
    setRawMatchDefaultFolder,
    setRawMatchFolderCandidates,
    setExecutionMode,
    setToolKey,
    showTopNotice,
  });
  const openDroppedPhotoFolder = useCallback((trail: BridgeFolderTrailItem[], file: FileSystemFileHandle) => {
    setFilenameSearch("");
    applyLabelFilterCommand({ kind: "all" });
    setFocusedPlainId(null);
    return loadDirectory(trail[trail.length - 1].handle, trail, undefined, file.name.normalize("NFC"));
  }, [applyLabelFilterCommand, loadDirectory, setFilenameSearch]);
  const { dragEvents, dragging, recentFolders, dropMessage, pickDroppedPhotoFolder, hasExplicitFolderDrop } = useOliviaBridgeLocalOpen({
    active: bridgeActive, loadDirectory, openPhotoFolder: openDroppedPhotoFolder, localTrail: breadcrumbs,
    pickLocalFolder, folderId: localView?.id, getFolderLoadGeneration,
  });
  const revealedDropView = useRef<string | null>(null);
  useEffect(() => {
    const path = localView?.revealPath;
    if (!path || scanStatus !== "ready" || revealedDropView.current === localView.id) return;
    const index = visibleJpgs.findIndex(photo => photo.relativePath === path);
    const plainFile = index < 0 ? visiblePlainFiles.find(file => file.relativePath === path) : undefined;
    if (index < 0 && !plainFile) return;
    const frame = requestAnimationFrame(() => {
      revealedDropView.current = localView.id;
      if (plainFile) {
        setFocusedId(null);
        setFocusedPlainId(plainFile.id);
        const selector = '[data-bridge-plain-file-id="' + CSS.escape(plainFile.id) + '"]';
        fileAreaRef.current?.querySelector(selector)?.scrollIntoView({ block: "nearest" });
      } else {
        setFocusedId(visibleJpgs[index].id);
        setFocusedPlainId(null);
        virtualLayoutRef.current?.scrollToIndex(index);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [fileAreaRef, localView, scanStatus, virtualLayoutRef, visibleJpgs, visiblePlainFiles]);
  const {
    link: nasLink,
    selection: linkedNasFolder,
    select: selectLinkedNasFolder,
    candidates: nasLinkCandidates,
    dismissCandidates: dismissNasLinkCandidates,
    reopenCandidates: reopenNasLinkCandidates,
    pickerOpen: nasLinkPickerOpen,
    pickerPath: nasLinkPickerPath,
    openPicker: openNasLinkPicker,
    closePicker: closeNasLinkPicker,
  } = useOliviaBridgeNasLink({ trail: breadcrumbs, folderId: !remoteFolder ? localView?.id : undefined, workerOnline: workerPresence.online, listReady: scanStatus === "ready" });
  const nasPathsRelativeToParent = Boolean(scan.classificationScope && scan.classificationScope.outputDirectory === breadcrumbs.at(-2)?.handle);
  const scopeSegments = useMemo(() => nasPathsRelativeToParent ? folderPathSegments.slice(0, -1) : folderPathSegments, [folderPathSegments, nasPathsRelativeToParent]);
  const localSelectionKey = localView?.cacheIdentity && scopeSegments.length
    ? localBridgeSelectionKey(localView.cacheIdentity, scopeSegments) : undefined;
  const selectionNasPath = remoteFolder?.path || (linkedNasFolder ? (
    nasPathsRelativeToParent ? parentRemoteNasPath(linkedNasFolder.path) : linkedNasFolder.path
  ) : undefined);
  const selectionFolderKey = selectionNasPath ? nasBridgeSelectionKey(selectionNasPath) : localSelectionKey;
  const sharedPaths = useMemo(() => bridgeSelectionPaths(scan.jpgs), [scan.jpgs]);
  const selectionSizes = useMemo(() => Object.fromEntries(scan.jpgs.map(({ id, size }) => [id, size])), [scan.jpgs]);
  const manualSelection = manualSelectedIdsRef.current;
  const removedSelection = manualRemovedIdsRef.current;
  const selectionDraft = useMemo(() => {
    if (scanStatus !== "ready" || !selectionFolderKey || !folderPath) return null;
    return projectBridgeSelectionSnapshot({
      folder: {
        folder_key: selectionFolderKey, nas_path: selectionNasPath ?? null, local_label: localSelectionKey ? scopeSegments.join(" / ") : folderPath,
        client_id: clientId ?? null, workflow_run_id: workflowRunId ?? null,
      },
      paths: sharedPaths,
      sizes: selectionSizes,
      source: selectionSource,
      manual: manualSelection,
      removed: removedSelection,
      excluded: excludedIds,
      ratings: effectiveRatings,
      colors: effectiveColorLabels,
      ratingEdits,
      oliviaRatings: ratings,
      oliviaColors: colorLabels,
      adobeRatings,
      adobeColors: adobeColorLabels,
      criteria: { ...labelFilters, view: fileFilter === "starred" || fileFilter === "colored" ? fileFilter : "all" },
    });
  }, [adobeColorLabels, adobeRatings, clientId, colorLabels, effectiveColorLabels, effectiveRatings, excludedIds,
    fileFilter, folderPath, labelFilters, localSelectionKey, manualSelection, ratingEdits, ratings, removedSelection, scanStatus,
    scopeSegments, selectionFolderKey, selectionNasPath, selectionSizes, selectionSource, sharedPaths, workflowRunId]);
  const restoreSharedSelection = useCallback((snapshot: BridgeSelectionSnapshot) => {
    const restored = restoreBridgeSelectionSnapshot(snapshot, sharedPaths);
    setRatings(restored.ratings);
    setRatingEdits(restored.ratingEdits);
    setColorLabels(restored.colors);
    setExcludedIds(restored.excluded);
    restoreAdobeMarks(restored.adobeRatings, restored.adobeColors);
    restoreSelectionState(snapshot.source, restored.manual,
      new Set([...Object.keys(restored.adobeRatings), ...Object.keys(restored.adobeColors)]), restored.removed);
    setLabelFilters({ rating: restored.criteria.rating, color: restored.criteria.color });
    setFileFilter(restored.criteria.view);
    rememberPublishedRatings(restored.effectiveRatings);
    setJpgRatingsByName(projectBridgeRatingsByName(scan.jpgs, restored.effectiveRatings), { overwrite: true });
  }, [rememberPublishedRatings, restoreAdobeMarks, restoreSelectionState, scan.jpgs, setColorLabels,
    setExcludedIds, setFileFilter, setJpgRatingsByName, setLabelFilters, setRatingEdits, setRatings, sharedPaths]);
  const selectionMarksReady = selectionSource === "olivia" || (localView ? localMarksReady : remoteMarksReady);
  const { selection: sharedSelection, saveSelectionNow, saveStatus } = useOliviaBridgeSharedSelection({
    draft: selectionDraft, paths: sharedPaths, canWrite: selectionMarksReady, localAlias: localSelectionKey, onRestore: restoreSharedSelection,
    folderSession: remoteFolder ? selectionFolderKey : localView?.id,
  });
  const bridgeContext = useMemo(() => selectionFolderKey ? {
    folderKey: selectionFolderKey,
    localPath: localSelectionKey ? scopeSegments.join("/") : undefined,
    localFolderKey: localSelectionKey,
    nasPath: selectionNasPath,
    selectionId: sharedSelection?.id,
    source: selectionSource,
    selectedCount: selectionDraft?.selected_files.length ?? 0,
    syncPending: !selectionMarksReady,
  } : undefined, [scopeSegments, localSelectionKey, selectionDraft?.selected_files.length,
    selectionFolderKey, selectionMarksReady, selectionNasPath, selectionSource, sharedSelection?.id]);
  useOliviaBridgeWorkspaceSync({
    active: bridgeActive,
    focusedIndex,
    visibleJpgs,
    focusedPhoto,
    visiblePlainFiles,
    focusedPlainFile,
    folderPath,
    localScan: activeFolder ? scan : null,
    scanReady: scanStatus === "ready",
    selectedJpgCount: selectedNames.length,
    bridgeContext,
    clientId,
    workflowRunId,
    ratings,
    ratingEdits,
    colorLabels,
    excludedIds,
    setFocusedId,
    setAnchorId,
    setFocusedPlainId,
    setPreviewSize,
  });

  useEffect(() => {
    if (remoteFolder) rememberBridgeRecentNasFolder(remoteFolder);
  }, [remoteFolder]);
  const visibleNasLinkCandidates = awaitingFolderScan || folderSourceOpen || nasPickerOpen || personSelectDialogOpen || gallerySelectDialogOpen || rawRootPromptOpen || sceneReviewOpen
    ? null : nasLinkCandidates;

  const remoteFolderQuery = useMemo(() => {
    if (!routeHref) return sp.get("remoteFolder");
    try {
      return new URL(routeHref, "https://olivia.local").searchParams.get("remoteFolder");
    } catch {
      return null;
    }
  }, [routeHref, sp]);
  const restoreLastFolder = useOliviaBridgeFolderRestore({
    remoteFolderQuery,
    getFolderLoadGeneration,
    hasExplicitFolderDrop,
    restoreTrail,
    setRestoreTrail,
    setRestoreMessage,
    setScanStatus,
    setExecutionMode,
    loadDirectory,
    loadRemoteDirectory: openRemoteRoot,
  });
  const [parentHelpFolderKey, setParentHelpFolderKey] = useState<string | null>(null);
  const showParentHelp = useCallback(() => setParentHelpFolderKey(displayedFolderKey), [displayedFolderKey]);
  const pickParentFolder = useCallback(() => {
    setParentHelpFolderKey(null);
    void pickLocalFolder();
  }, [pickLocalFolder]);
  const folderNavigation = useOliviaBridgeFolderNavigation({
    root: folderTreeRoot,
    activeFolder: displayedFolder,
    awaitingFolderScan,
    folderError: scanStatus === "error",
    catalog: folderCatalog,
    onLocalRootUp: showParentHelp,
    loadDirectory,
    loadRemoteDirectory,
    openRemoteRoot,
    getFolderLoadGeneration,
    restoreLastFolder,
  });
  const { openTreeFolder, restoreBrowserFolder, handleFolderShortcut } = folderNavigation;
  const openChildFolder = useCallback((entry: BridgeFolderTreeEntry) => {
    rootRef.current?.focus({ preventScroll: true });
    openTreeFolder(entry);
  }, [openTreeFolder]);

  const fileActions = useOliviaBridgeFileActions({ getFolderLoadGeneration, refresh: retryFolderLoad, notify: showTopNotice });
  const closeFileActions = fileActions.close;
  const openPhotoMenu = useCallback((photo: BridgeJpgFile, files: readonly BridgeJpgFile[], bounds: Pick<BridgePhotoContext, "anchor" | "x" | "y">) => {
    setPhotoMenu({ ...bounds, photo, files, isPhoto: true, folderGeneration: getFolderLoadGeneration() });
  }, [getFolderLoadGeneration]);

  const {
    moveFocus,
    moveGridFocus,
    selectAllVisibleJpgs,
    handleFileAreaClick,
    handleFileAreaContextMenu,
    handleFileAreaClickCapture,
    toggleFocusedSelection,
    focusPlainFile,
  } = useOliviaBridgePhotoNavigation({
    visibleJpgs,
    visiblePhotoById,
    selectedIds,
    anchorId,
    focusedId,
    focusedIndex,
    fileAreaRef,
    virtualLayoutRef,
    suppressThumbnailClickRef,
    selectionSourceRef,
    setSelectedIds,
    setAnchorId,
    setFocusedId,
    setFocusedPlainId,
    setPreviewSize,
    showAdobeSelectionNotice,
    onOpenPhotoMenu: openPhotoMenu,
  });
  const openFileAreaMenu = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    const anchor = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-bridge-plain-file-id]") : null;
    const id = anchor?.dataset.bridgePlainFileId;
    const file = id ? scan.raws.find((entry) => entry.id === id) ?? scan.sidecars.find((entry) => entry.id === id) : undefined;
    if (!anchor || !file) {
      handleFileAreaContextMenu(event);
      return;
    }
    event.preventDefault();
    focusPlainFile(file.id);
    const rect = anchor.getBoundingClientRect();
    setPhotoMenu({
      anchor, x: event.clientX || rect.left, y: event.clientY || rect.bottom, photo: file, files: [file], isPhoto: false,
      folderGeneration: getFolderLoadGeneration(),
    });
  }, [focusPlainFile, getFolderLoadGeneration, handleFileAreaContextMenu, scan.raws, scan.sidecars]);
  const closePhotoMenu = useCallback((restoreFocus = false) => {
    if (restoreFocus) (photoMenu?.anchor.isConnected ? photoMenu.anchor : fileAreaRef.current)?.focus({ preventScroll: true });
    setPhotoMenu(null);
  }, [fileAreaRef, photoMenu]);
  useEffect(() => {
    if (!bridgeActive || awaitingFolderScan) setPhotoMenu(null);
  }, [awaitingFolderScan, bridgeActive]);

  const {
    fullscreenPhoto,
    fullscreenIndex,
    fullscreenTotal,
    openFullscreenPreview,
    moveFullscreenPreview,
  } = useOliviaBridgePreviewNavigation({
    selectionReviewOpen,
    reviewActivePhoto,
    reviewActiveIndex,
    reviewPhotoCount: reviewPhotos.length,
    focusedPhoto,
    focusedIndex,
    visiblePhotoCount: visibleJpgs.length,
    moveReview,
    moveFocus,
    setFullscreenPreviewOpen,
  });

  const resizeThumbnails = useCallback((direction: -1 | 1) => {
    setThumbnailSize((value) => Math.min(
      THUMBNAIL_SIZE_MAX,
      Math.max(THUMBNAIL_SIZE_MIN, value + (direction * THUMBNAIL_SIZE_STEP)),
    ));
  }, []);

  const closeDialogs = useCallback(() => {
    closeFileActions();
    closeFolderDialogs();
    closeNasLinkPicker();
    if (visibleNasLinkCandidates) dismissNasLinkCandidates();
    closePersonSelectImport();
    closeGallerySelectImport();
    rootRef.current?.focus();
  }, [closeFileActions, closeFolderDialogs, closeGallerySelectImport, closeNasLinkPicker, closePersonSelectImport, dismissNasLinkCandidates, visibleNasLinkCandidates]);
  const focusBridgePhoto = useCallback((photoId = focusedId) => {
    const root = rootRef.current;
    const photo = photoId ? root?.querySelector<HTMLElement>(`[data-bridge-photo-id="${CSS.escape(photoId)}"]`) : null;
    (photo ?? root)?.focus({ preventScroll: true });
  }, [focusedId]);
  const closeSelectionReview = useCallback(() => {
    exitSelectionReview();
    const previous = selectionReviewStart.current;
    selectionReviewStart.current = null;
    if (!previous) return;
    setFocusedId(previous.focusedId);
    setFocusedPlainId(previous.focusedPlainId);
    setAnchorId(previous.anchorId);
    if (fileAreaRef.current) fileAreaRef.current.scrollTop = previous.scrollTop;
    focusBridgePhoto(previous.focusedId);
  }, [exitSelectionReview, fileAreaRef, focusBridgePhoto]);
  const wasBridgeActive = useRef(bridgeActive);
  useLayoutEffect(() => {
    if (bridgeActive && !wasBridgeActive.current) focusBridgePhoto();
    wasBridgeActive.current = bridgeActive;
  }, [bridgeActive, focusBridgePhoto]);
  useLayoutEffect(() => {
    const toolbar = rootRef.current?.querySelector<HTMLElement>("[data-bridge-toolbar]");
    const thumbnails = workspaceRef.current?.querySelector<HTMLElement>(`.${styles.browserPanel}`);
    if (!toolbar || !thumbnails) return;
    const alignToolbar = () => {
      const endInset = Math.max(0, toolbar.getBoundingClientRect().right - thumbnails.getBoundingClientRect().right);
      const value = `${endInset}px`;
      if (toolbar.style.getPropertyValue("--bridge-toolbar-end-inset") !== value) {
        toolbar.style.setProperty("--bridge-toolbar-end-inset", value);
      }
    };
    alignToolbar();
    const observer = new ResizeObserver(alignToolbar);
    observer.observe(toolbar);
    observer.observe(thumbnails);
    return () => observer.disconnect();
  }, [workspaceRef]);
  const closeSceneReview = useCallback(() => {
    setSceneReviewOpen(false);
    focusBridgePhoto();
  }, [focusBridgePhoto]);
  const closeSceneInput = useCallback(() => {
    if (!departmentPickerOpen) return false;
    closeDepartmentPicker();
    focusBridgePhoto();
    return true;
  }, [closeDepartmentPicker, departmentPickerOpen, focusBridgePhoto]);
  const closeTool = useCallback(() => setToolKey(undefined), []);
  const canSendFolder = Boolean(selectionDraft) && !awaitingFolderScan;
  const disabledReasonFor = useCallback((key: BridgeToolCommand) => {
    if (!canSendFolder) return undefined;
    if (key === "classification" && !scan.jpgs.length) return "현재 폴더에 분류할 JPG가 없습니다.";
    if (key === "select" && !selectedIds.size) return "사진을 먼저 골라 주세요.";
    if ((key === "resize" || key === "rename" || key === "tcut") && !localSelectionKey) return "이 Mac에서 사진 폴더를 열어 주세요.";
    if (key !== "jpg-prep" && key !== "classification" && key !== "select" && !selectionMarksReady) return "Adobe 별점을 확인하는 중입니다.";
    return undefined;
  }, [canSendFolder, localSelectionKey, scan.jpgs.length, selectedIds.size, selectionMarksReady]);

  const launchPhotoTool = useCallback((href: string) => {
    if (desktopWindowMode) launchApp(href, undefined, { clientId, workflowRunId });
    else window.location.assign(href);
  }, [clientId, desktopWindowMode, launchApp, workflowRunId]);

  const openStandalone = useCallback(async (tool: BridgeStandaloneTool, wholeFolder = false, handoff?: string, paths?: readonly string[]) => {
    const request = ++launchRequest.current;
    const generation = getFolderLoadGeneration();
    const row = tool === "classification" ? null : await saveSelectionNow();
    if (request !== launchRequest.current || generation !== getFolderLoadGeneration()) return;
    const folderKey = tool === "classification" ? selectionFolderKey : row?.folder_key;
    if (!folderKey) throw new Error(tool === "classification" ? "분류할 폴더를 다시 열어 주세요." : "셀렉 저장을 확인하지 못했습니다. 다시 시도해 주세요.");
    const fileScope = paths ? rememberBridgePhotoToolFiles(folderKey, paths) : undefined;
    const href = bridgePhotoToolHref(tool, {
      folderKey, selectionId: row?.id, localKey: remoteFolder ? undefined : localSelectionKey,
      wholeFolder, handoff, fileScope,
    });
    launchPhotoTool(href);
  }, [getFolderLoadGeneration, launchPhotoTool, localSelectionKey, remoteFolder, saveSelectionNow, selectionFolderKey]);

  const sendToTool = useCallback((key: BridgeStandaloneTool) => {
    const reason = disabledReasonFor(key);
    if (reason) {
      setToolFailure({ key, folderId: localView?.id, reason });
      return;
    }
    setToolFailure(null);
    const whole = key === "jpg-prep" || !selectionDraft?.selected_files.length;
    if (whole && key !== "jpg-prep" && !window.confirm("고른 사진이 없습니다. 폴더 전체로 진행할까요?")) return;
    void openStandalone(key, whole).catch((error: unknown) => {
      setToolFailure({ key, folderId: localView?.id, reason: error instanceof Error ? error.message : "사진 도구를 열지 못했습니다." });
    });
  }, [disabledReasonFor, localView?.id, openStandalone, selectionDraft?.selected_files.length]);

  const bridgeChatView = useMemo(() => {
    const href = routeHref ?? `/olivia-bridge?${sp.toString()}`;
    return readBridgeChatTask(new URL(href, "https://olivia.local"));
  }, [routeHref, sp]);
  useEffect(() => {
    if (!bridgeChatView?.localKey || loadedChatFolder.current === bridgeChatView.id
      || selectionFolderKey === bridgeChatView.folderKey) return;
    const id = /^local:([^/]+)\//u.exec(bridgeChatView.localKey)?.[1];
    if (!id) return;
    let active = true;
    void (async () => {
      const directory = await readBridgeFolderHandle(id);
      if (!directory) throw new Error("이 Mac에서 해당 폴더를 Bridge로 열어 주세요.");
      const trail = [{ name: directory.name, handle: directory }];
      const permission = await queryBridgeFolderTrailPermission(trail, "read");
      if (!active) return;
      loadedChatFolder.current = bridgeChatView.id;
      if (permission === "granted") await loadDirectory(directory, trail);
      else {
        setRestoreTrail(trail);
        setRestoreMessage("분류 검토에 사용할 폴더 접근을 허용해 주세요.");
      }
    })().catch((error: unknown) => {
      if (active) reportBridgeChatJob(bridgeChatView, "error", error instanceof Error ? error.message : "작업 폴더를 열지 못했습니다.");
    });
    return () => { active = false; };
  }, [bridgeChatView, loadDirectory, selectionFolderKey, setRestoreMessage, setRestoreTrail]);

  useEffect(() => {
    if (!bridgeChatView || openedChatReview.current === bridgeChatView.id || scanStatus !== "ready") return;
    const localMatches = bridgeChatView.localKey && localView?.cacheIdentity === /^local:([^/]+)\//u.exec(bridgeChatView.localKey)?.[1];
    if (selectionFolderKey !== bridgeChatView.folderKey && !localMatches) return;
    openedChatReview.current = bridgeChatView.id;
    setSceneReviewOpen(true);
    reportBridgeChatJob(bridgeChatView, "done", "분류 검토 창을 열었습니다.");
  }, [bridgeChatView, localView?.cacheIdentity, scanStatus, selectionFolderKey]);

  const openTool = useCallback((key: BridgeToolCommand) => {
    focusBridgePhoto();
    if (!canSendFolder) {
      launchRequest.current++;
      setToolFailure(null);
      launchPhotoTool(bridgePhotoToolHref(key));
      return;
    }
    if (key === "select") {
      selectionReviewStart.current = { focusedId, focusedPlainId, anchorId, scrollTop: fileAreaRef.current?.scrollTop ?? 0 };
      openSelectionReview();
      return;
    }
    if (key === "classification") {
      setSceneReviewOpen(true);
      return;
    }
    sendToTool(key);
  }, [anchorId, canSendFolder, fileAreaRef, focusBridgePhoto, focusedId, focusedPlainId, launchPhotoTool, openSelectionReview, sendToTool]);

  const stageScenePlan = useCallback((plan: BridgeClassificationPlan) => {
    sceneHandoff.current = stageStandaloneBridgePlan(plan);
  }, []);
  const openClassificationPlan = useCallback(() => {
    const plan = sceneHandoff.current;
    sceneHandoff.current = null;
    void (plan ?? Promise.resolve(undefined)).then((id) => openStandalone("classification", true, id))
      .catch((error: unknown) => showTopNotice(error instanceof Error ? error.message : "사진 분류 작업을 열지 못했습니다."));
  }, [openStandalone, showTopNotice]);

  const dialogOpen = folderSourceOpen || nasPickerOpen || nasLinkPickerOpen || Boolean(visibleNasLinkCandidates)
    || personSelectDialogOpen || gallerySelectDialogOpen || rawRootPromptOpen || fileActions.busy;
  const activePhotoMenu = bridgeActive && !dialogOpen && !awaitingFolderScan
    && photoMenu?.folderGeneration === getFolderLoadGeneration() ? photoMenu : null;
  const contextFileIds = activePhotoMenu ? new Set(activePhotoMenu.files.map(({ id }) => id)) : undefined;
  const contextRating = activePhotoMenu ? effectiveRatings[activePhotoMenu.photo.id] ?? 0 : 0;
  const contextSendReason = (tool: BridgeToolCommand) => (activePhotoMenu?.files.length ?? 0) > BRIDGE_FILE_ACTION_LIMIT
    ? "파일을 10,000개 이하로 나눠 주세요."
    : canSendFolder ? disabledReasonFor(tool) : "사진이 든 폴더를 먼저 열어 주세요.";
  const sendContextFiles = (tool: BridgeToolCommand, context: BridgePhotoContext) => {
    if (contextSendReason(tool) || context.folderGeneration !== getFolderLoadGeneration()) return;
    const paths = bridgeSelectionPaths(context.files).map(({ path }) => path);
    if (paths.length !== context.files.length) {
      showTopNotice("보낼 사진 경로를 확인하지 못했습니다.");
      return;
    }
    void openStandalone(tool, false, undefined, paths).catch((cause: unknown) =>
      showTopNotice(cause instanceof Error ? cause.message : "선택한 사진을 보내지 못했습니다."));
  };
  const contextFileReason = (action: BridgeFileAction, context: BridgePhotoContext) => {
    if (context.files.length > BRIDGE_FILE_ACTION_LIMIT) return "파일을 10,000개 이하로 나눠 주세요.";
    if (action === "rename" && context.files.length > 1) return contextSendReason("rename");
    if (context.files.some((file) => !isBridgeActionFile(file.name))) return "사진 또는 XMP 파일을 선택해 주세요.";
    if (remoteFolder) return workerPresence.online === true ? undefined : "Mac Studio Worker를 연결해 주세요.";
    if (!activeFolder || context.files.some((file) => !file.handle || !file.parentHandle)) return "사진이 들어 있는 폴더를 열어 주세요.";
    if ((action === "copy" || action === "move") && !fileActions.pickerSupported) return "Chrome 또는 Edge에서 폴더를 선택해 주세요.";
    return undefined;
  };
  const runContextFileAction = (action: BridgeFileAction, context: BridgePhotoContext) => {
    if (contextFileReason(action, context) || context.folderGeneration !== getFolderLoadGeneration()) return;
    if (action === "rename" && context.files.length > 1) {
      sendContextFiles("rename", context);
      return;
    }
    void fileActions.begin({ action, files: context.files, folder: activeFolder, remotePath: remoteFolder?.path, folderGeneration: context.folderGeneration });
  };
  const handleKeyboard = useOliviaBridgeKeyboard({
    compactFiltersOpen,
    closeCompactFilters,
    dialogOpen,
    closeDialogs,
    handleSearchFilterShortcut,
    resizeThumbnails,
    toolKey,
    sceneReviewOpen,
    selectionReviewOpen,
    fullscreenPreviewOpen,
    openSelectionReview,
    closeSelectionReview,
    closeFullscreenPreview,
    moveFullscreenPreview,
    moveReview,
    removeReviewPhoto,
    restoreReviewPhoto,
    openFullscreenPreview,
    applyRating,
    applyColorLabel,
    toggleExcluded,
    closeSceneReview,
    closeSceneInput,
    closeTool,
    selectAllVisibleJpgs,
    moveGridFocus,
    handleFolderShortcut,
    awaitingFolderScan,
  });

  const centerFileCount = visibleJpgs.length + (showRaws ? scan.raws.length : 0) + (showSidecars ? scan.sidecars.length : 0);
  const {
    scenePhotoByName,
    scenes,
    sceneBoundaryReviewCount,
    scenePlanDisabledReason,
    applyScenePlan,
  } = useOliviaBridgeSceneReviewModel({
    jpgs: scan.jpgs,
    sceneReviewOpen,
    sceneState,
    photoDepartmentResolution,
    departmentLoading,
    hasActiveFolder,
    activeFolder: scan.classificationScope?.outputDirectory ?? activeFolder,
    folderPath,
    folderPathSegments,
    stageBridgeClassificationPlan: stageScenePlan,
    setSceneReviewOpen,
    openClassificationPlan,
    reportScenePlanError,
  });

  const {
    changeSelectionSource,
    addCustomerSelectionToAdminSelection,
    refreshAdobeMarks,
  } = useOliviaBridgeSelectionActions({
    folderSelectionSourceKey,
    activateSelectionSource,
    adobeRatings,
    publishRatingsForSource,
    customerSelectedIds,
    setSelectedIds,
    resetComparisonFilter,
    syncAdobeBridgeSelection,
  });
  const headerLocation = remoteFolder?.displayPath ?? activeFolderName;
  const headerSource = remoteFolder ? "nas" : activeFolder || localView ? "local" : null;
  const reviewTitle = fullscreenPreviewOpen ? undefined : sceneReviewOpen ? "분류 검토" : selectionReviewOpen ? "사진 셀렉" : undefined;
  const firstSelectionRating = selectionDraft?.ratings[selectionDraft.selected_files[0]];
  const selectionRating = firstSelectionRating && selectionDraft?.selected_files.every((path) => selectionDraft.ratings[path] === firstSelectionRating)
    ? firstSelectionRating : undefined;
  const showReadFailureInNavigator = scanStatus === "error" && Boolean(folderTreeRoot || scan.jpgs.length || scan.raws.length || scan.sidecars.length);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("olivia-bridge-header", { detail: {
      folder: headerLocation, source: headerSource, error: scanStatus === "error", reviewTitle,
    } }));
  }, [headerLocation, headerSource, scanStatus, reviewTitle]);

  useEffect(() => {
    if (!bridgeActive || !reviewTitle) return;
    const escapeChat = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape" || event.isComposing || event.repeat) return;
      if (!(event.target instanceof Element) || !event.target.closest("[data-desktop-tool-chat]")) return;
      event.preventDefault();
      if (isTypingTarget(event.target)) focusBridgePhoto();
      else if (dialogOpen) closeDialogs();
      else if (sceneReviewOpen) {
        if (!closeSceneInput()) closeSceneReview();
      } else closeSelectionReview();
    };
    window.addEventListener("keydown", escapeChat);
    return () => window.removeEventListener("keydown", escapeChat);
  }, [bridgeActive, closeDialogs, closeSceneInput, closeSceneReview, closeSelectionReview, dialogOpen, focusBridgePhoto, reviewTitle, sceneReviewOpen]);
  useEffect(() => () => {
    window.dispatchEvent(new CustomEvent("olivia-bridge-header", { detail: null }));
  }, []);
  return (
    <div ref={rootRef} className={styles.bridge} data-desktop-ui={desktopWindowMode ? "true" : "false"} tabIndex={0} onKeyDown={handleKeyboard} {...dragEvents} aria-label="Olivia Bridge 사진 작업공간">
      <OliviaBridgeTopBars
        ratingCount={selectionFilters.find((item) => item.key === "starred")?.count ?? 0}
        colorCount={selectionFilters.find((item) => item.key === "colored")?.count ?? 0}
        rightTools={<div className={styles.bridgeToolbarRight}>
          <div className={styles.photoSortControl} aria-label="사진 표시 순서">
            <button type="button" data-active={jpgSortMode === "filename"} onClick={() => setJpgSortMode("filename")}>파일명</button>
            <button type="button" data-active={jpgSortMode === "capture"} onClick={() => setJpgSortMode("capture")}
              title={captureMetadataState.fallbackCount ? `EXIF 없음 ${captureMetadataState.fallbackCount.toLocaleString("ko-KR")}장 · 수정시각 사용` : "EXIF 촬영순"}>
              촬영순{captureMetadataState.status === "loading" ? ` ${captureMetadataState.completed}/${captureMetadataState.total}` : ""}
            </button>
          </div>
          <button type="button" className={styles.compactPreviewButton} onClick={openCompactPreview} aria-label="미리보기 열기">미리보기</button>
          <button type="button" className={styles.ocrSearchButton} aria-label="사진 속 글자 검색" aria-pressed={ocr.enabled} title="사진 속 글자 검색" onClick={() => {
            ocr.toggle();
            window.requestAnimationFrame(() => searchInputRef.current?.focus());
          }}><ScanText size={14} aria-hidden="true" /> OCR</button>
          {ocr.enabled ? <OliviaBridgeOcrSearchField ocr={ocr} inputRef={searchInputRef} disabledReason={ocrDisabledReason} /> : <label className={styles.filenameSearch}>
            <Search size={13} aria-hidden="true" />
            <input ref={searchInputRef} type="search" value={filenameSearch} onChange={(event) => setFilenameSearch(event.currentTarget.value)} placeholder="파일명 검색" aria-label="파일명 검색" />
            {filenameSearch ? <button type="button" onClick={clearFilenameSearch} aria-label="검색 지우기">×</button> : <kbd>⌘F</kbd>}
          </label>}
          <details className={styles.bridgeGridControl}>
            <summary aria-label="그리드 설정"><LayoutGrid size={16} /></summary>
            <div className={styles.bridgeGridPopover}>
              <label>썸네일 크기 <input type="range" min={THUMBNAIL_SIZE_MIN} max={THUMBNAIL_SIZE_MAX} step={THUMBNAIL_SIZE_STEP} value={thumbnailSize} onChange={(event) => setThumbnailSize(Number(event.currentTarget.value))} /></label>
              {nasLink?.status === "choose" ? <button type="button" onClick={reopenNasLinkCandidates}>NAS 연결 후보 보기</button> : null}
              {nasLink?.status === "missing" ? <button type="button" onClick={openNasLinkPicker}>NAS에서 같은 폴더 찾기</button> : null}
            </div>
          </details>
        </div>}
        searchStatus={ocr.enabled ? <OliviaBridgeOcrSearchStatus ocr={ocr} disabledReason={ocrDisabledReason} visibleCount={visibleJpgs.length} /> : null}
        hasActiveFolder={hasActiveFolder}
        folderSourceOpen={folderSourceOpen}
        onOpenFolderSource={openFolderSourceChooser}
        recentFolders={recentFolders}
        dropMessage={dropMessage}
        onOpenDroppedFolder={pickDroppedPhotoFolder}
        toolFailure={toolFailure && toolFailure.folderId === localView?.id
          ? { reason: toolFailure.reason, retry: () => { if (toolFailure.key !== "select") sendToTool(toolFailure.key); } }
          : undefined}
        localStatus={localView ? {
          id: localView.id, reading: scanStatus === "loading", verifying: localView.verifying && scanStatus === "loading", failed: scanStatus === "error",
          total: scan.jpgs.length,
          unreadableFolders: scan.unreadableFolders ?? [],
          unreadableFiles: scan.unreadableFiles ?? [],
        } : undefined}
        onRetryLocalLoad={retryFolderLoad}
        selectionSource={selectionSource}
        onSelectionSourceChange={changeSelectionSource}
        adobeSelectionLoading={adobeSelectionLoading}
        adobeMarkStatus={adobeMarkStatus}
        onRefreshAdobeMarks={refreshAdobeMarks}
        includeNestedJpgs={includeNestedJpgs}
        canToggleNestedJpgs={Boolean(activeFolder) && scanStatus !== "loading"}
        onNestedJpgsChange={changeNestedJpgVisibility}
        compactFilterButtonRef={compactFilterButtonRef}
        compactFiltersOpen={compactFiltersOpen}
        onOpenCompactFilters={openCompactFilters}
        onOpenSelection={openSelectionPreview}
        topNotice={topNotice}
      />

      <main ref={workspaceRef} className={styles.workspace} data-compact-preview={compactPreviewOpen ? "true" : "false"}>
        {compactFiltersOpen ? <button type="button" className={styles.compactFilterBackdrop} aria-label="필터 닫기" onClick={closeCompactFilters} /> : null}
        <OliviaBridgeFolderPanel
          panelRef={folderPanelRef}
          compactOpen={compactFiltersOpen}
          onCloseCompact={closeCompactFilters}
          root={folderTreeRoot}
          tree={{
            activePath: folderNavigation.activePath,
            selectedPath: folderNavigation.selectedPath,
            catalog: folderCatalog,
            expanded: folderNavigation.expanded,
            folderImageCounts,
            folderTotals,
            countExpandedFolder,
            onFolderExpanded: folderNavigation.setFolderExpanded,
            onOpenFolder: openTreeFolder,
          }}
          fileFilters={fileFilters}
          selectionFilters={selectionFilters}
          fileFilter={fileFilter}
          hasLabelFilters={hasLabelFilters}
          onChooseFileFilter={chooseFileFilter}
          galleryTitle={galleryCustomerResult?.gallery.title}
          hasCustomerComparison={Boolean(galleryCustomerResult)}
          comparisonCounts={comparisonCounts}
          comparisonFilter={comparisonFilter}
          onComparisonFilterChange={setComparisonFilter}
          hasLinkedQuality={Boolean(galleryCustomerResult?.personSelectEventId)}
          jpgCount={scan.jpgs.length}
          qualityCounts={qualityCounts}
          qualityFilter={qualityFilter}
          onQualityFilterChange={setQualityFilter}
          qualityJob={qualityJob}
          qualityMessage={qualityMessage}
          onStartQuality={startLinkedQualityAnalysis}
          onControlQuality={controlLinkedQualityAnalysis}
          onPickLocal={pickLocalFolder}
          onPickNas={pickNasFolder}
          retryFolderRead={showReadFailureInNavigator ? retryFolderLoad : undefined}
        />

        <BridgePaneDivider
          pane="folder"
          workspaceRef={workspaceRef}
          oppositePaneRef={previewPanelRef}
          controls="olivia-bridge-folder-panel"
          label="폴더 영역 너비 조절"
        />

        <OliviaBridgeBrowserPanel
          activeFolderName={activeFolderName || undefined}
          searchActive={filenameSearchTokens.length > 0 || Boolean(ocr.result)}
          searchInProgress={ocr.result?.status === "running"}
          visibleJpgs={visibleJpgs}
          centerFileCount={centerFileCount}
          scan={scan}
          scanStatus={scanStatus}
          loadProgress={remoteLoadProgress}
          showFolderReadFailure={scanStatus === "error" && !showReadFailureInNavigator}
          awaitingFolderScan={awaitingFolderScan}
          displayedFolderKey={displayedFolderKey}
          navigation={folderNavigation}
          showParentHelp={folderNavigation.isLocalRoot && parentHelpFolderKey !== null && parentHelpFolderKey === displayedFolderKey}
          onPickParentFolder={pickParentFolder}
          onOpenChild={openChildFolder}
          localView={localView}
          virtualLayoutRef={virtualLayoutRef}
          visibleMarkIds={visibleMarkIds}
          onRemoteVisible={requestRemoteVisible}
          onRetryFolderLoad={retryFolderLoad}
          restoreTrailAvailable={restoreTrail.length > 0}
          restoreMessage={restoreMessage}
          activeRatingFilterName={activeRatingFilterName}
          activeColorFilterName={activeColorFilterName}
          labelFilters={labelFilters}
          thumbnailSize={thumbnailSize}
          selectedIds={selectedIds}
          customerSelectedIds={customerSelectedIds}
          customerRatings={customerRatings}
          focusedId={focusedId}
          focusedPlainId={focusedPlainFile?.id ?? null}
          selectionSource={selectionSource}
          adobeSelectedIds={adobeSelectedIdsRef.current}
          manualSelectedIds={manualSelectedIdsRef.current}
          excludedIds={excludedIds}
          effectiveRatings={effectiveRatings}
          effectiveColorLabels={effectiveColorLabels}
          qualityByBridgeId={qualityByBridgeId}
          rawMarkByFileKey={rawMarkByFileKey}
          rawAdobeMarks={rawAdobeMarks}
          showRaws={showRaws}
          showSidecars={showSidecars}
          fileAreaRef={fileAreaRef}
          marqueeRef={marqueeRef}
          onApplyLabelFilterCommand={applyLabelFilterCommand}
          onRestoreLastFolder={restoreBrowserFolder}
          onFileAreaClickCapture={handleFileAreaClickCapture}
          onFileAreaClick={handleFileAreaClick}
          onFileAreaContextMenu={openFileAreaMenu}
          onFileAreaPointerDown={handleFileAreaPointerDown}
          onFileAreaPointerMove={handleFileAreaPointerMove}
          onFileAreaPointerUp={handleFileAreaPointerUp}
          onFileAreaPointerCancel={handleFileAreaPointerCancel}
          onFocusPlainFile={focusPlainFile}
        />


        <BridgePaneDivider
          pane="preview"
          workspaceRef={workspaceRef}
          oppositePaneRef={folderPanelRef}
          controls="olivia-bridge-preview-panel"
          label="미리보기 영역 너비 조절"
        />

        <OliviaBridgePreviewPanel
          awaitingFolderScan={awaitingFolderScan}
          panelRef={previewPanelRef}
          previewTab={previewTab}
          onPreviewTabChange={setPreviewTab}
          onCloseCompact={closeCompactPreview}
          selectedCount={selectedPhotos.length}
          selectionSource={selectionSource}
          lastFocusedName={focusedPhoto?.name ?? focusedPlainFile?.name ?? "없음"}
          adobeSelectedCount={adobeSelectedCount}
          manualSelectedCount={manualSelectedCount}
          focusedPhoto={focusedPhoto}
          focusedPlainFile={focusedPlainFile}
          customerSelected={Boolean(focusedPhoto && customerSelectedIds.has(focusedPhoto.id))}
          customerRating={focusedPhoto ? customerRatings[focusedPhoto.id] ?? 0 : 0}
          customerNote={focusedPhoto ? customerNotes[focusedPhoto.id] ?? "" : ""}
          quality={focusedPhoto ? qualityByBridgeId[focusedPhoto.id] : undefined}
          selectedRatingMixed={selectedRatingMixed}
          commonSelectedRating={commonSelectedRating}
          onApplyRating={applyRating}
          selectedColorMixed={selectedColorMixed}
          commonSelectedColor={commonSelectedColor}
          onApplyColorLabel={applyColorLabel}
          onClearColorLabels={() => clearColorLabels()}
          allSelectedExcluded={allSelectedExcluded}
          onToggleExcluded={toggleExcluded}
          onOpenFullscreen={openFullscreenPreview}
          folderPath={folderPath}
          selectedNamesCount={selectedNames.length}
          focusedIndex={focusedIndex}
          visibleCount={visibleJpgs.length}
          onMoveFocus={moveFocus}
          previewSize={previewSize}
          onPreviewSize={setPreviewSize}
          focusedRating={focusedPhoto ? effectiveRatings[focusedPhoto.id] ?? 0 : 0}
          focusedSelected={Boolean(focusedPhoto && selectedIds.has(focusedPhoto.id))}
          onToggleFocusedSelection={toggleFocusedSelection}
        />
      </main>

      <OliviaBridgeActionBar
        active={bridgeActive}
        blocked={dialogOpen || sceneReviewOpen || selectionReviewOpen || fullscreenPreviewOpen || Boolean(toolKey) || Boolean(activePhotoMenu)}
        onRun={openTool}
        disabledReasonFor={disabledReasonFor}
        folderName={hasActiveFolder ? activeFolderName : undefined}
        selectedCount={selectionDraft?.selected_files.length ?? 0}
        selectionSource={selectionSource}
        selectionRating={selectionRating}
        saveStatus={saveStatus}
        unreadableFolderCount={localView ? 0 : scan.unreadableFolderCount}
        ignoredCount={scan.ignoredCount}
      />
      {activePhotoMenu && contextFileIds ? <OliviaBridgePhotoMenu
        context={activePhotoMenu} onClose={closePhotoMenu} onOpen={openFullscreenPreview}
        onRating={(value) => applyRating(value, false, contextFileIds)}
        onColor={(value) => value === null ? clearColorLabels(contextFileIds) : applyColorLabel(value, false, contextFileIds)}
        onExcluded={() => toggleExcluded(false, contextFileIds)}
        onSend={(tool) => sendContextFiles(tool, activePhotoMenu)}
        onFileAction={(action) => runContextFileAction(action, activePhotoMenu)}
        sendReason={contextSendReason} fileReason={(action) => contextFileReason(action, activePhotoMenu)}
        rating={activePhotoMenu.files.every(({ id }) => (effectiveRatings[id] ?? 0) === contextRating) ? contextRating : null}
      /> : null}
      {fileActions.dialogs}

      <OliviaBridgeViewLayer
        sceneReview={sceneReviewOpen ? {
          subtitle: sceneState.stage,
          rect: floatingWindowRectsRef.current["scene-review"],
          onRectChange: (rect) => updateFloatingWindowRect("scene-review", rect),
          onClose: closeSceneReview,
          content: {
            sceneState,
            departmentLoading,
            departmentError,
            departmentPickerOpen,
            departmentResolution: photoDepartmentResolution,
            scenes,
            scenePhotoByName,
            photoCount: scan.jpgs.length,
            boundaryReviewCount: sceneBoundaryReviewCount,
            scenePlanDisabledReason,
            onRetry: retrySceneAnalysis,
            onOpenDepartmentPicker: openDepartmentPicker,
            onChooseDepartment: chooseDepartment,
            onApplyScenePlan: applyScenePlan,
          },
        } : null}
        selectionReview={selectionReviewOpen ? {
          photos: reviewPhotos,
          activeId: resolvedReviewActiveId,
          rating: reviewActivePhoto ? effectiveRatings[reviewActivePhoto.id] ?? 0 : 0,
          colorLabel: reviewActivePhoto ? effectiveColorLabels[reviewActivePhoto.id] : undefined,
          excluded: Boolean(reviewActivePhoto && excludedIds.has(reviewActivePhoto.id)),
          removedCount: reviewRemoved.length,
          onFocus: focusReviewPhoto,
          onMove: moveReview,
          onRemove: removeReviewPhoto,
          onRestore: restoreReviewPhoto,
          onOpenFullscreen: openFullscreenPreview,
          onClose: closeSelectionReview,
        } : null}
        fullscreenPreview={fullscreenPreviewOpen && fullscreenPhoto ? {
          photo: fullscreenPhoto,
          position: fullscreenIndex + 1,
          total: fullscreenTotal,
          rating: effectiveRatings[fullscreenPhoto.id] ?? 0,
          colorLabel: effectiveColorLabels[fullscreenPhoto.id],
          canMovePrevious: selectionReviewOpen ? fullscreenTotal > 1 : fullscreenIndex > 0,
          canMoveNext: selectionReviewOpen ? fullscreenTotal > 1 : fullscreenIndex >= 0 && fullscreenIndex < fullscreenTotal - 1,
          onMove: moveFullscreenPreview,
          onClose: closeFullscreenPreview,
        } : null}
        folderSourceDialog={folderSourceOpen ? {
          error: localFolderPickerError,
          localPickerBusy: localFolderPickerBusy,
          onClose: closeFolderSourceChooser,
          onPickLocal: pickLocalFolder,
          onPickNas: pickNasFolder,
        } : null}
        gallerySelectionDialog={gallerySelectDialogOpen ? {
          result: galleryCustomerResult,
          loading: selectGalleriesLoading,
          error: gallerySelectError,
          galleries: selectGalleries,
          sharedProjects: sharedSelectProjects,
          importingId: gallerySelectImportingId,
          onClose: closeGallerySelectImport,
          onAddToAdmin: addCustomerSelectionToAdminSelection,
          onChooseAnother: chooseAnotherGallerySelection,
          onRetry: () => void loadSelectGalleries(),
          onImportGallery: (gallery) => void importGalleryCustomerSelection(gallery),
          onImportShared: (project) => void importSharedProjectSelection(project),
        } : null}
        personSelectionDialog={personSelectDialogOpen ? {
          result: personSelectResult,
          loading: personSelectEventsLoading,
          error: personSelectError,
          events: personSelectEvents,
          importingId: personSelectImportingId,
          onClose: closePersonSelectImport,
          onChooseAnother: chooseAnotherPersonSelect,
          onRetry: () => void loadPersonSelectEvents(),
          onImport: (event) => void importPersonSelectEvent(event),
        } : null}
        rawRootPromptDialog={rawRootPromptOpen ? {
          error: rawRootPromptError,
          onClose: closeRawRootPrompt,
          onPickRoot: () => void pickRawSearchRoot(),
          onUseCurrent: openRawMatchWithCurrentScope,
        } : null}
        nasLinkDialog={visibleNasLinkCandidates ? {
          candidates: visibleNasLinkCandidates,
          onClose: dismissNasLinkCandidates,
          onFind: openNasLinkPicker,
          onSelect: selectLinkedNasFolder,
        } : null}
        nasPicker={nasLinkPickerOpen ? {
          initialPath: nasLinkPickerPath,
          purpose: "nas-link",
          onCancel: closeNasLinkPicker,
          onSelectRemote: selectLinkedNasFolder,
        } : nasPickerOpen ? {
          initialPath: remoteFolder?.path && /^root-\d+(?:\/|$)/u.test(remoteFolder.path) ? remoteFolder.path : undefined,
          onCancel: cancelNasPicker,
          onSelectRemote: selectNasFolder,
        } : null}
      />

      {dragging ? <div className={styles.dropOverlay} role="status">여기에 놓으면 폴더가 열립니다</div> : null}
    </div>
  );
}
