"use client";

import { LayoutGrid, Search } from "lucide-react";
import { useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { BridgePaneDivider } from "@/components/olivia-bridge/OliviaBridgePaneDivider";
import {
  BRIDGE_TOOL_ITEMS,
  OliviaBridgeActionBar,
  type BridgeToolKey as ToolKey,
} from "@/components/olivia-bridge/OliviaBridgeActionBar";
import {
  OliviaBridgeFolderPanel,
} from "@/components/olivia-bridge/OliviaBridgeFolderPanel";
import { OliviaBridgePreviewPanel } from "@/components/olivia-bridge/OliviaBridgePreviewPanel";
import { OliviaBridgeBrowserPanel } from "@/components/olivia-bridge/OliviaBridgeBrowserPanel";
import { useOliviaBridgeSceneAnalysis } from "@/components/olivia-bridge/useOliviaBridgeSceneAnalysis";
import { useOliviaBridgeAdobeMarks } from "@/components/olivia-bridge/useOliviaBridgeAdobeMarks";
import { useOliviaBridgeCaptureMetadata } from "@/components/olivia-bridge/useOliviaBridgeCaptureMetadata";
import { useOliviaBridgePersonSelectionImport } from "@/components/olivia-bridge/useOliviaBridgePersonSelectionImport";
import { useOliviaBridgeCustomerSelectionImport } from "@/components/olivia-bridge/useOliviaBridgeCustomerSelectionImport";
import { useOliviaBridgeFolderCounts } from "@/components/olivia-bridge/useOliviaBridgeFolderCounts";
import { useOliviaBridgeFolderCatalog } from "@/components/olivia-bridge/useOliviaBridgeFolderCatalog";
import { useOliviaBridgeMarqueeSelection } from "@/components/olivia-bridge/useOliviaBridgeMarqueeSelection";
import { useOliviaBridgeSelectionReview } from "@/components/olivia-bridge/useOliviaBridgeSelectionReview";
import { useOliviaBridgeSelectionLabels } from "@/components/olivia-bridge/useOliviaBridgeSelectionLabels";
import { useOliviaBridgeKeyboard } from "@/components/olivia-bridge/useOliviaBridgeKeyboard";
import { useOliviaBridgeFolderRestore } from "@/components/olivia-bridge/useOliviaBridgeFolderRestore";
import { useOliviaBridgePhotoNavigation } from "@/components/olivia-bridge/useOliviaBridgePhotoNavigation";
import { useOliviaBridgeVisibleFiles } from "@/components/olivia-bridge/useOliviaBridgeVisibleFiles";
import { useOliviaBridgeSelectionState } from "@/components/olivia-bridge/useOliviaBridgeSelectionState";
import { useOliviaBridgeFolderLoading } from "@/components/olivia-bridge/useOliviaBridgeFolderLoading";
import { useOliviaBridgeLocalOpen } from "@/components/olivia-bridge/useOliviaBridgeLocalOpen";
import { rememberBridgeRecentNasFolder, useOliviaBridgeNasLink } from "@/components/olivia-bridge/useOliviaBridgeNasLink";
import { useOliviaBridgeFolderActions } from "@/components/olivia-bridge/useOliviaBridgeFolderActions";
import { useOliviaBridgeToolLaunch } from "@/components/olivia-bridge/useOliviaBridgeToolLaunch";
import { useOliviaBridgeSharedSelection } from "@/components/olivia-bridge/useOliviaBridgeSharedSelection";
import {
  bridgeSelectionPaths, localBridgeSelectionKey, nasBridgeSelectionKey,
  projectBridgeSelectionSnapshot, restoreBridgeSelectionSnapshot, type BridgeSelectionSnapshot,
} from "@/lib/photo-bridge/sharedSelection";
import { projectBridgeRatingsByName } from "@/lib/photo-bridge/selectionProjection";
import { useOliviaBridgeWorkspaceSync } from "@/components/olivia-bridge/useOliviaBridgeWorkspaceSync";
import { useOliviaBridgeFilters } from "@/components/olivia-bridge/useOliviaBridgeFilters";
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
import { OliviaBridgeOverlayLayer } from "@/components/olivia-bridge/OliviaBridgeOverlayLayer";
import type { BridgeRawCopyDraft } from "@/components/olivia-bridge/OliviaBridgeRawCopy";
import { OliviaBridgeTopBars } from "@/components/olivia-bridge/OliviaBridgeTopBars";
import type { BridgeJpgFile, BridgeJpgSortMode } from "@/lib/photo-bridge/bridgeFiles";
import { bridgeFolderKey, bridgeLocalFolderEntry, bridgeRemoteFolderEntry, type BridgeFolderTreeEntry } from "@/lib/photo-bridge/folderTree";
import type { BridgeVirtualLayout } from "@/lib/photo-bridge/gridWindow";
import { EMPTY_BRIDGE_LABEL_FILTERS, hasActiveBridgeLabelFilters } from "@/lib/photo-bridge/labels";
import type { BridgeLocalFolderView } from "@/lib/photo-bridge/localFolderView";
import { BRIDGE_NAS_LOCAL_NOTICE, BRIDGE_NAS_RETOUCH_LIMIT, type BridgeNasToolSource } from "@/lib/photo-bridge/nasFolderLink";
import {
  normalizePhotoToolFileKey,
} from "@/lib/photo-bridge/toolLinkage";
import type { BridgeRawMatchTargetMode } from "@/lib/photo-bridge/rawMatchDelivery";
import { usePhotoStudioExecution } from "@/components/photo-workspace/PhotoStudioExecutionContext";
import { useDesktopWindowMode, useDesktopWindowRoute } from "@/lib/desktopWindowContext";
import { useDesktopAppLauncher } from "@/components/olivia-os/useDesktopAppLauncher";
import { storePhotoRetouchHandoff } from "@/lib/photo-retouch/handoff";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";
import styles from "./OliviaBridgeWorkspace.module.css";

const THUMBNAIL_SIZE_MIN = 96;
const THUMBNAIL_SIZE_MAX = 240;
const THUMBNAIL_SIZE_STEP = 18;
const THUMBNAIL_SIZE_DEFAULT = 156;

export default function OliviaBridgeWorkspace({
  clientId,
  workflowRunId,
}: {
  clientId?: string;
  workflowRunId?: string;
} = {}) {
  const sp = useSearchParams();
  const desktopWindowMode = useDesktopWindowMode();
  const launchApp = useDesktopAppLauncher();
  const { routeHref } = useDesktopWindowRoute();
  const {
    workerPresence,
    currentLocalFolder,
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
    stageBridgeClassificationPlan,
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
    scanError,
    setScanError,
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
    remoteProjectSelection,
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
    selectedIdsRef,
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
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [toolKey, setToolKey] = useState<ToolKey>();
  const [rawCopyDraft, setRawCopyDraft] = useState<(BridgeRawCopyDraft & { signature: string; folderKey: string | null }) | null>(null);
  const [completedRawCopy, setCompletedRawCopy] = useState<string | null>(null);
  const [rawMatchTargetMode, setRawMatchTargetMode] = useState<BridgeRawMatchTargetMode>("criteria");
  const [linkedTool, setLinkedTool] = useState<{
    key: "raw-match" | "classification";
    folderId: string;
    source: BridgeNasToolSource;
    jpgs: BridgeJpgFile[];
  } | null>(null);
  const nasToolRequestRef = useRef(0);
  const [sceneReviewOpen, setSceneReviewOpen] = useState(false);
  const [thumbnailSize, setThumbnailSize] = useState(THUMBNAIL_SIZE_DEFAULT);
  const [localView, setLocalView] = useState<BridgeLocalFolderView | null>(null);
  const [waitingTool, setWaitingTool] = useState<{ key: ToolKey; folderId: string } | null>(null);
  const [toolFailure, setToolFailure] = useState<{ key: ToolKey; folderId: string; reason: string } | null>(null);
  const [jpgSortMode, setJpgSortMode] = useState<BridgeJpgSortMode>("filename");
  const [focusedPlainId, setFocusedPlainId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const workspaceRef = useRef<HTMLElement>(null);
  const folderPanelRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const compactFilterButtonRef = useRef<HTMLButtonElement>(null);
  const previewPanelRef = useRef<HTMLElement>(null);
  const virtualLayoutRef = useRef<BridgeVirtualLayout | null>(null);
  const visibleMarkIds = useRef<readonly string[]>([]);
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
  const { folderImageCounts, folderTotals } = useOliviaBridgeFolderCounts(
    displayedFolderKey, scan.folders, scan.jpgs.length, folderJpgCounts, scanStatus === "ready",
  );
  const captureMetadataState = useOliviaBridgeCaptureMetadata({
    jpgSortMode,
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
    openPersonSelectImport,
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
    openGallerySelectImport,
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
    prioritizeLocalMarks,
    localMarksReady,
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
  const sceneAnalysisJpgs = useMemo(
    () => selectedIds.size ? scan.jpgs.filter((photo) => selectedIds.has(photo.id)) : [],
    [scan.jpgs, selectedIds],
  );
  const {
    sceneState,
    departmentLoading,
    departmentError,
    departmentPickerOpen,
    chooseDepartment,
    retrySceneAnalysis,
    openDepartmentPicker,
    reportScenePlanError,
  } = useOliviaBridgeSceneAnalysis({
    enabled: sceneReviewOpen,
    hasActiveFolder,
    scanStatus,
    jpgs: sceneAnalysisJpgs,
    folderPath,
    folderPathSegments,
    clientId,
    workflowRunId,
    setDepartmentResolution: setPhotoDepartmentResolution,
  });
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
  const filtersUseAdobe = selectionSource !== "olivia" && (hasLabelFilters
    || fileFilter === "starred" || fileFilter === "colored" || fileFilter === "selected" || fileFilter === "unselected");
  const waitForMarkFilters = Boolean(localView && filtersUseAdobe && !localMarksReady);
  useEffect(() => {
    if (waitForMarkFilters) prioritizeLocalMarks();
  }, [localView?.id, prioritizeLocalMarks, waitForMarkFilters]);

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
    fileFilter: waitForMarkFilters ? "jpg" : fileFilter,
    labelFilters: waitForMarkFilters ? EMPTY_BRIDGE_LABEL_FILTERS : labelFilters,
    filenameSearch,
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
  const activeTool = BRIDGE_TOOL_ITEMS.find((item) => item.key === toolKey);
  const rawCopyPhotos = useMemo(() => visibleJpgs.filter((photo) => {
    if (excludedIds.has(photo.id)) return false;
    return (effectiveRatings[photo.id] ?? 0) > 0 || Boolean(effectiveColorLabels[photo.id]);
  }), [effectiveColorLabels, effectiveRatings, excludedIds, visibleJpgs]);
  const rawCopySignature = useMemo(() => JSON.stringify([displayedFolderKey, rawCopyPhotos.map(({ id }) => id).sort()]), [displayedFolderKey, rawCopyPhotos]);
  const noteRawCopyComplete = useCallback(() => {
    if (rawCopyDraft) setCompletedRawCopy(rawCopyDraft.signature);
  }, [rawCopyDraft]);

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
    closeSelectionReview,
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

  const { loadDirectory, loadRemoteDirectory, loadDroppedFiles, retryFolderLoad, getFolderLoadGeneration, awaitingFolderScan } = useOliviaBridgeFolderLoading({
    includeNestedJpgs,
    localRoot: localRoot?.handle ?? null,
    selectionSourceRef,
    setIncludeNestedJpgs,
    rootRef,
    setRemoteLoadProgress,
    setExecutionMode,
    setScanStatus,
    setScanError,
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
  const { dragEvents, dragging, recentFolders, dropMessage } = useOliviaBridgeLocalOpen({
    loadDirectory, loadDroppedFiles, pickLocalFolder, folderId: localView?.id, getFolderLoadGeneration,
  });
  const {
    link: nasLink,
    selection: linkedNasFolder,
    verify: verifyLinkedNasPhotos,
    select: selectLinkedNasFolder,
    candidates: nasLinkCandidates,
    dismissCandidates: dismissNasLinkCandidates,
    reopenCandidates: reopenNasLinkCandidates,
    pickerOpen: nasLinkPickerOpen,
    pickerPath: nasLinkPickerPath,
    openPicker: openNasLinkPicker,
    closePicker: closeNasLinkPicker,
  } = useOliviaBridgeNasLink({ trail: breadcrumbs, folderId: !remoteFolder ? localView?.id : undefined, workerOnline: workerPresence.online });
  const localSelectionKey = localView?.cacheIdentity && folderPathSegments.length
    ? localBridgeSelectionKey(localView.cacheIdentity, folderPathSegments) : undefined;
  const selectionNasPath = remoteFolder?.path || linkedNasFolder?.path;
  const selectionFolderKey = selectionNasPath ? nasBridgeSelectionKey(selectionNasPath) : localSelectionKey;
  const sharedPaths = useMemo(() => bridgeSelectionPaths(scan.jpgs), [scan.jpgs]);
  const selectionSizes = useMemo(() => Object.fromEntries(scan.jpgs.map(({ id, size }) => [id, size])), [scan.jpgs]);
  const manualSelection = manualSelectedIdsRef.current;
  const removedSelection = manualRemovedIdsRef.current;
  const selectionDraft = useMemo(() => {
    if (scanStatus !== "ready" || !selectionFolderKey || !folderPath) return null;
    return projectBridgeSelectionSnapshot({
      folder: {
        folder_key: selectionFolderKey, nas_path: selectionNasPath ?? null, local_label: folderPath,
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
    fileFilter, folderPath, labelFilters, manualSelection, ratingEdits, ratings, removedSelection, scanStatus,
    selectionFolderKey, selectionNasPath, selectionSizes, selectionSource, sharedPaths, workflowRunId]);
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
  const { selection: sharedSelection } = useOliviaBridgeSharedSelection({
    draft: selectionDraft, paths: sharedPaths, localAlias: localSelectionKey, onRestore: restoreSharedSelection,
    folderSession: remoteFolder ? selectionFolderKey : localView?.id,
  });
  const bridgeContext = useMemo(() => selectionFolderKey ? {
    folderKey: selectionFolderKey,
    localPath: localSelectionKey ? folderPathSegments.join("/") : undefined,
    nasPath: selectionNasPath,
    selectionId: sharedSelection?.id,
    source: selectionSource,
    selectedCount: selectionDraft?.selected_files.length ?? 0,
  } : undefined, [folderPathSegments, localSelectionKey, selectionDraft?.selected_files.length,
    selectionFolderKey, selectionNasPath, selectionSource, sharedSelection?.id]);
  useOliviaBridgeWorkspaceSync({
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
  const visibleNasLinkCandidates = awaitingFolderScan || folderSourceOpen || nasPickerOpen || personSelectDialogOpen || gallerySelectDialogOpen || rawRootPromptOpen || activeTool || sceneReviewOpen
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
  });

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
    closeFolderDialogs();
    closeNasLinkPicker();
    if (visibleNasLinkCandidates) dismissNasLinkCandidates();
    closePersonSelectImport();
    closeGallerySelectImport();
    rootRef.current?.focus();
  }, [closeFolderDialogs, closeGallerySelectImport, closeNasLinkPicker, closePersonSelectImport, dismissNasLinkCandidates, visibleNasLinkCandidates]);
  const closeSceneReview = useCallback(() => setSceneReviewOpen(false), []);
  const closeTool = useCallback(() => {
    nasToolRequestRef.current += 1;
    setToolKey(undefined);
    setLinkedTool(null);
    setRawCopyDraft(null);
  }, []);

  const nasPathsRelativeToParent = Boolean(scan.classificationScope && scan.classificationScope.outputDirectory === breadcrumbs.at(-2)?.handle);
  const openLinkedNasTool = useCallback(async (key: "raw-match" | "classification", photos: BridgeJpgFile[]) => {
    if (!localView || !photos.length) return;
    const generation = getFolderLoadGeneration();
    const request = ++nasToolRequestRef.current;
    showTopNotice(`선택한 사진 ${photos.length.toLocaleString("ko-KR")}장의 NAS 경로를 확인 중입니다.`, 15_000);
    const source = await verifyLinkedNasPhotos(photos.map((photo) => photo.relativePath), nasPathsRelativeToParent);
    if (generation !== getFolderLoadGeneration() || request !== nasToolRequestRef.current) return;
    showTopNotice("");
    setSceneReviewOpen(false);
    setLinkedTool({
      key, folderId: localView.id, source,
      jpgs: photos.map((photo, index) => ({
        ...photo,
        relativePath: source.photoPaths[index],
        name: source.photoPaths[index].split("/").at(-1) ?? photo.name,
      })),
    });
    setToolKey(key);
  }, [getFolderLoadGeneration, localView, nasPathsRelativeToParent, showTopNotice, verifyLinkedNasPhotos]);

  const openLinkedRawFromSelect = useCallback((relativePaths: string[]) => {
    if (awaitingFolderScan || !linkedNasFolder) return;
    const prefix = nasPathsRelativeToParent ? `${breadcrumbs.at(-1)?.name.normalize("NFC") ?? ""}/` : "";
    const photoByPath = new Map(scan.jpgs.map((photo) => [photo.relativePath.normalize("NFC"), photo]));
    const photos = relativePaths.flatMap((file) => {
      const photo = photoByPath.get(`${prefix}${file.normalize("NFC")}`);
      return photo ? [photo] : [];
    });
    if (photos.length !== relativePaths.length) {
      showTopNotice(`현재 브릿지 폴더에서 선택한 사진 ${(relativePaths.length - photos.length).toLocaleString("ko-KR")}장의 상대경로를 찾지 못했습니다.`, 5_000);
      return;
    }
    const generation = getFolderLoadGeneration();
    setRawMatchTargetMode("active-selection");
    void openLinkedNasTool("raw-match", photos).catch((error: unknown) => {
      if (generation === getFolderLoadGeneration()) showTopNotice(error instanceof Error ? error.message : "RAW 매칭에 필요한 NAS 경로를 확인하지 못했습니다.", 5_000);
    });
  }, [awaitingFolderScan, breadcrumbs, getFolderLoadGeneration, linkedNasFolder, nasPathsRelativeToParent, openLinkedNasTool, scan.jpgs, showTopNotice]);

  const { openTool: launchTool, toolDisabledReason } = useOliviaBridgeToolLaunch({
    currentLocalFolder,
    remoteFolder,
    linkedNasFolder,
    allJpgs: scan.jpgs,
    onOpenLinkedTool: openLinkedNasTool,
    scanStatus,
    workerOnline: workerPresence.online,
    selectedIds,
    selectedIdsRef,
    visibleJpgs,
    setSelectedIds,
    setSelectedJpgFiles,
    setSceneReviewOpen,
    setRawMatchTargetMode,
    setToolKey,
  });
  const rawCopyDisabledReason = scanStatus !== "ready" ? "사진 폴더를 먼저 선택해 주세요."
    : remoteFolder && !remoteFolder.path ? "NAS에서 촬영 폴더를 먼저 열어 주세요."
      : selectionSource !== "olivia" && !localView && adobeSelectionLoading ? "Adobe 별점을 확인하는 중입니다."
        : !rawCopyPhotos.length && (!localView || localMarksReady || selectionSource === "olivia")
          ? "별점이나 컬러로 매칭할 사진을 골라 주세요." : undefined;
  const disabledReasonFor = useCallback((key: ToolKey) => key === "raw-match"
    ? rawCopyDisabledReason : toolDisabledReason(key), [rawCopyDisabledReason, toolDisabledReason]);
  const startRawCopy = useCallback(() => {
    if (!rawCopyPhotos.length || (rawCopyDraft && toolKey === "raw-match" && rawCopyDraft.folderKey === displayedFolderKey)) return;
    const localTrail = (nasPathsRelativeToParent ? breadcrumbs.slice(0, -1) : breadcrumbs).map(({ name }) => name);
    const folderName = remoteFolder ? activeFolderName : localTrail.at(-1) || activeFolderName;
    if (!folderName) return;
    setLinkedTool(null);
    setRawCopyDraft({
      source: {
        kind: remoteFolder ? "nas" : "local",
        folderName,
        path: remoteFolder?.path ?? localTrail.join("/"),
        displayPath: remoteFolder?.displayPath ?? (localTrail.join(" / ") || folderName),
      },
      photos: rawCopyPhotos,
      signature: rawCopySignature,
      folderKey: displayedFolderKey,
    });
    setSceneReviewOpen(false);
    setToolKey("raw-match");
  }, [activeFolderName, breadcrumbs, displayedFolderKey, nasPathsRelativeToParent, rawCopyDraft, rawCopyPhotos, rawCopySignature, remoteFolder, toolKey]);
  const launchLocalTool = useCallback(async (key: ToolKey, folderId: string) => {
    const reason = disabledReasonFor(key);
    if (reason) {
      setToolFailure({ key, folderId, reason });
      return;
    }
    const generation = getFolderLoadGeneration();
    try {
      if (key === "raw-match") startRawCopy();
      else await launchTool(key);
    } catch (error) {
      if (generation === getFolderLoadGeneration()) setToolFailure({ key, folderId, reason: error instanceof Error ? error.message : "선택한 도구를 열지 못했습니다." });
    }
  }, [disabledReasonFor, getFolderLoadGeneration, launchTool, startRawCopy]);

  const openTool = useCallback((key: ToolKey) => {
    if (awaitingFolderScan) return;
    nasToolRequestRef.current += 1;
    if (linkedTool && linkedTool.folderId !== localView?.id) setLinkedTool(null);
    setWaitingTool(null);
    setToolFailure(null);
    if (!localView) {
      if (key === "raw-match") {
        if (!rawCopyDisabledReason) startRawCopy();
      } else void launchTool(key);
      return;
    }
    if ((key === "raw-match" || key === "select") && selectionSource !== "olivia" && !localMarksReady) {
      const reason = disabledReasonFor(key);
      if (reason) {
        setToolFailure({ key, folderId: localView.id, reason });
        return;
      }
      setWaitingTool({ key, folderId: localView.id });
      prioritizeLocalMarks();
      showTopNotice(adobeMarkStatus.failed && !adobeSelectionLoading
        ? "별점을 읽지 못한 사진이 있습니다. 별점 확인에서 다시 시도해 주세요."
        : "별점을 모두 확인한 뒤 선택한 도구를 엽니다.");
      return;
    }
    void launchLocalTool(key, localView.id);
  }, [adobeMarkStatus.failed, adobeSelectionLoading, awaitingFolderScan, disabledReasonFor, launchLocalTool, launchTool, linkedTool, localMarksReady, localView, prioritizeLocalMarks, rawCopyDisabledReason, selectionSource, showTopNotice, startRawCopy]);

  useEffect(() => {
    if (!waitingTool) return;
    if (waitingTool.folderId !== localView?.id || selectionSource === "olivia") {
      setWaitingTool(null);
      return;
    }
    if (localMarksReady) {
      setWaitingTool(null);
      void launchLocalTool(waitingTool.key, waitingTool.folderId);
    }
  }, [launchLocalTool, localMarksReady, localView?.id, selectionSource, waitingTool]);
  const retouchDisabledReason = awaitingFolderScan || scanStatus !== "ready"
    ? "사진 폴더를 먼저 선택해 주세요."
    : !remoteFolder && !linkedNasFolder
      ? nasLink?.status === "searching" ? "NAS에서 같은 폴더를 찾고 있습니다." : BRIDGE_NAS_LOCAL_NOTICE
      : !scan.jpgs.length
        ? "현재 폴더에 보정할 JPG가 없습니다."
        : linkedNasFolder && workerPresence.online === false ? "Mac Studio가 꺼져 있어요."
        : undefined;
  const openPhotoRetouching = useCallback(async () => {
    if (retouchDisabledReason || typeof window === "undefined") {
      if (retouchDisabledReason) showTopNotice(retouchDisabledReason, 5_000);
      return;
    }
    const generation = getFolderLoadGeneration();
    const request = ++nasToolRequestRef.current;
    try {
      const paths = selectedPhotos.map((photo) => photo.relativePath);
      const targetPaths = paths.length ? paths : scan.jpgs.map((photo) => photo.relativePath);
      if (!remoteFolder && targetPaths.length > BRIDGE_NAS_RETOUCH_LIMIT) {
        throw new Error(`사진 보정은 한 번에 ${BRIDGE_NAS_RETOUCH_LIMIT.toLocaleString("ko-KR")}장까지 선택할 수 있습니다.`);
      }
      if (!remoteFolder) showTopNotice(`사진 ${targetPaths.length.toLocaleString("ko-KR")}장의 NAS 경로를 확인 중입니다.`, 15_000);
      const matched = remoteFolder ? null : await verifyLinkedNasPhotos(targetPaths, nasPathsRelativeToParent);
      if (generation !== getFolderLoadGeneration() || request !== nasToolRequestRef.current) return;
      const sourcePath = matched?.selection.path ?? remoteFolder?.path;
      if (!sourcePath) return;
      showTopNotice("");
      const handoffId = storePhotoRetouchHandoff(window.sessionStorage, {
        sourcePath,
        selectedFileNames: matched?.photoPaths ?? paths,
        ...(matched ? { exactSelection: true } : {}),
      });
      const href = `/photo-retouching?tab=match&handoff=${encodeURIComponent(handoffId)}`;
      if (desktopWindowMode) launchApp(href, "사진 보정");
      else window.location.assign(href);
    } catch (error) {
      if (generation === getFolderLoadGeneration() && request === nasToolRequestRef.current) showTopNotice(error instanceof Error ? error.message : "사진 보정에 사용할 NAS 경로를 확인하지 못했습니다.", 5_000);
    }
  }, [desktopWindowMode, getFolderLoadGeneration, launchApp, nasPathsRelativeToParent, remoteFolder, retouchDisabledReason, scan.jpgs, selectedPhotos, showTopNotice, verifyLinkedNasPhotos]);

  const handleKeyboard = useOliviaBridgeKeyboard({
    compactFiltersOpen,
    closeCompactFilters,
    dialogOpen: folderSourceOpen || nasPickerOpen || nasLinkPickerOpen || Boolean(visibleNasLinkCandidates) || personSelectDialogOpen || gallerySelectDialogOpen || rawRootPromptOpen,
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
    closeTool,
    openTool,
    selectAllVisibleJpgs,
    moveGridFocus,
    handleFolderShortcut,
    awaitingFolderScan,
  });

  const centerFileCount = visibleJpgs.length + (showRaws ? scan.raws.length : 0) + (showSidecars ? scan.sidecars.length : 0);
  const {
    scenePhotoByName,
    selectedSceneAnalysis,
    selectedScenes,
    sceneBoundaryReviewCount,
    scenePlanReady,
    scenePlanDisabledReason,
    applyScenePlan,
  } = useOliviaBridgeSceneReviewModel({
    jpgs: scan.jpgs,
    selectedIds,
    selectionSource,
    sceneReviewOpen,
    sceneState,
    photoDepartmentResolution,
    departmentLoading,
    adobeSelectionLoading,
    hasActiveFolder,
    activeFolder: scan.classificationScope?.outputDirectory ?? activeFolder,
    folderPath,
    folderPathSegments,
    stageBridgeClassificationPlan,
    setSceneReviewOpen,
    setToolKey,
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
  const droppedLabel = localView?.droppedFileCount !== undefined ? `놓은 파일 ${(scanStatus === "ready" ? centerFileCount : localView.droppedFileCount).toLocaleString("ko-KR")}장` : undefined;
  const linkedToolSource = linkedTool?.key === toolKey && linkedTool?.folderId === localView?.id ? linkedTool : null;
  const headerLocation = remoteFolder?.displayPath ?? activeFolderName;
  const headerSource = remoteFolder ? "nas" : activeFolder || localView ? "local" : null;
  const headerLinked = Boolean(nasLink?.status === "linked" && workerPresence.nasConnected);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("olivia-bridge-header", { detail: {
      folder: headerLocation, source: headerSource, linked: headerLinked, error: scanStatus === "error",
    } }));
  }, [headerLocation, headerSource, headerLinked, scanStatus]);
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
          <label className={styles.filenameSearch}>
            <Search size={13} aria-hidden="true" />
            <input ref={searchInputRef} type="search" value={filenameSearch} onChange={(event) => setFilenameSearch(event.currentTarget.value)} placeholder="파일명 검색" aria-label="파일명 검색" />
            {filenameSearch ? <button type="button" onClick={clearFilenameSearch} aria-label="검색 지우기">×</button> : <kbd>⌘F</kbd>}
          </label>
          <details className={styles.bridgeGridControl}>
            <summary aria-label="그리드 설정"><LayoutGrid size={16} /></summary>
            <div className={styles.bridgeGridPopover}>
              <label>썸네일 크기 <input type="range" min={THUMBNAIL_SIZE_MIN} max={THUMBNAIL_SIZE_MAX} step={THUMBNAIL_SIZE_STEP} value={thumbnailSize} onChange={(event) => setThumbnailSize(Number(event.currentTarget.value))} /></label>
              {nasLink?.status === "choose" ? <button type="button" onClick={reopenNasLinkCandidates}>NAS 연결 후보 보기</button> : null}
              {nasLink?.status === "missing" ? <button type="button" onClick={openNasLinkPicker}>NAS에서 같은 폴더 찾기</button> : null}
            </div>
          </details>
        </div>}
        hasActiveFolder={hasActiveFolder}
        folderSourceOpen={folderSourceOpen}
        onOpenFolderSource={openFolderSourceChooser}
        recentFolders={recentFolders}
        dropMessage={dropMessage}
        toolFailure={toolFailure && toolFailure.folderId === localView?.id
          ? { reason: toolFailure.reason, retry: () => openTool(toolFailure.key) }
          : undefined}
        localStatus={localView ? {
          id: localView.id, reading: scanStatus === "loading", verifying: localView.verifying && scanStatus === "loading", failed: scanStatus === "error",
          total: scan.jpgs.length, droppedLabel,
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
          nasOnline={workerPresence.online === true && workerPresence.nasConnected !== false}
        />

        <BridgePaneDivider
          pane="folder"
          workspaceRef={workspaceRef}
          oppositePaneRef={previewPanelRef}
          controls="olivia-bridge-folder-panel"
          label="폴더 영역 너비 조절"
        />

        <OliviaBridgeBrowserPanel
          activeFolderName={droppedLabel ?? (activeFolderName || undefined)}
          filenameSearchActive={filenameSearchTokens.length > 0}
          visibleJpgs={visibleJpgs}
          centerFileCount={centerFileCount}
          scan={scan}
          scanStatus={scanStatus}
          loadProgress={remoteLoadProgress}
          scanError={scanError}
          awaitingFolderScan={awaitingFolderScan}
          displayedFolderKey={displayedFolderKey}
          navigation={folderNavigation}
          showParentHelp={folderNavigation.isLocalRoot && parentHelpFolderKey !== null && parentHelpFolderKey === displayedFolderKey}
          onPickParentFolder={pickParentFolder}
          onOpenChild={openChildFolder}
          localView={localView}
          virtualLayoutRef={virtualLayoutRef}
          visibleMarkIds={visibleMarkIds}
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
          onFileAreaContextMenu={handleFileAreaContextMenu}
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
          onClearColorLabels={clearColorLabels}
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
        rawSelectionCount={rawCopyPhotos.length}
        jpgPrepared={Boolean(scan.classificationScope) || folderPathSegments.some((name) => name.normalize("NFC").toUpperCase() === "JPG전체")}
        rawCompleted={completedRawCopy === rawCopySignature}
        activeToolKey={toolKey}
        sceneReviewOpen={sceneReviewOpen}
        disabledReasonFor={disabledReasonFor}
        onOpenTool={openTool}
        hasActiveFolder={hasActiveFolder}
        scanReady={scanStatus === "ready"}
        onOpenGallerySelection={openGallerySelectImport}
        onOpenPersonSelection={openPersonSelectImport}
        onOpenRetouch={openPhotoRetouching}
        retouchDisabledReason={retouchDisabledReason}
        activeRatingFilterName={activeRatingFilterName}
        activeColorFilterName={activeColorFilterName}
        unreadableFolderCount={localView ? 0 : scan.unreadableFolderCount}
        ignoredCount={scan.ignoredCount}
      />

      <OliviaBridgeOverlayLayer
        containerRef={rootRef}
        sceneReview={sceneReviewOpen ? {
          subtitle: adobeSelectionLoading ? "Adobe Bridge 선택 동기화 중" : sceneState.stage,
          rect: floatingWindowRectsRef.current["scene-review"],
          onRectChange: (rect) => updateFloatingWindowRect("scene-review", rect),
          onClose: () => setSceneReviewOpen(false),
          content: {
            sceneState,
            departmentLoading,
            departmentError,
            departmentPickerOpen,
            departmentResolution: photoDepartmentResolution,
            selectedScenes,
            scenePhotoByName,
            selectedFileCount: selectedSceneAnalysis?.files.length ?? 0,
            boundaryReviewCount: sceneBoundaryReviewCount,
            scenePlanReady,
            scenePlanDisabledReason,
            onRetry: retrySceneAnalysis,
            onOpenDepartmentPicker: openDepartmentPicker,
            onChooseDepartment: chooseDepartment,
            onApplyScenePlan: applyScenePlan,
          },
        } : null}
        toolWindow={activeTool && (linkedTool?.key !== toolKey || linkedToolSource) ? {
          tool: activeTool,
          activeFolderName,
          selectedCount: (toolKey === "raw-match" && rawCopyDraft?.folderKey === displayedFolderKey ? rawCopyDraft.photos.length : undefined)
            ?? linkedToolSource?.jpgs.length ?? selectedNames.length,
          rawCopy: toolKey === "raw-match" && rawCopyDraft?.folderKey === displayedFolderKey
            ? { draft: rawCopyDraft, onComplete: noteRawCopyComplete } : undefined,
          rect: floatingWindowRectsRef.current[`tool-${activeTool.key}`],
          onRectChange: (rect) => updateFloatingWindowRect(`tool-${activeTool.key}`, rect),
          onClose: closeTool,
          embeddedTool: {
            clientId,
            workflowRunId,
            initialRemoteSelection: linkedToolSource?.source.selection ?? remoteProjectSelection,
            initialRemoteJpgs: linkedToolSource?.jpgs ?? selectedPhotos,
            bridgeJpgRoot: scan.classificationScope?.outputDirectory,
            linkedNasSource: linkedToolSource?.source,
            onStartLinkedRawMatch: linkedNasFolder && workerPresence.online === true ? openLinkedRawFromSelect : undefined,
            rawMatchTargetMode,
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
