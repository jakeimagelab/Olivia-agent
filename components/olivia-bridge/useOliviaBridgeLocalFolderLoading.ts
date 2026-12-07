"use client";

import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";

import type { OliviaBridgeFolderLoadingBindings } from "@/components/olivia-bridge/oliviaBridgeFolderLoadingTypes";
import { scanDroppedBridgeFiles, type BridgeFolderScan } from "@/lib/photo-bridge/bridgeFiles";
import { loadLocalBridgeFolderSnapshot } from "@/lib/photo-bridge/folderLoader";
import { readBridgeFolderSelectionSource, readBridgeLocalFolderMarks } from "@/lib/photo-bridge/folderSession";
import { createBridgeLocalDiagnostics, type BridgeLocalFolderView } from "@/lib/photo-bridge/localFolderView";
import {
  bridgeRawMatchDefaultFolder,
  bridgeRawMatchFolderCandidates,
  readBridgeLocalFolderSnapshot,
  readBridgeScrollTop,
  saveBridgeFolderTrail,
  saveBridgeLocalFolderSnapshot,
  type BridgeFolderTrailItem,
} from "@/lib/photo-bridge/recentFolder";

export function useOliviaBridgeLocalFolderLoading(
  bindings: OliviaBridgeFolderLoadingBindings,
  loadGenerationRef: MutableRefObject<number>,
  abortRef: MutableRefObject<AbortController | null>,
  retryRef: MutableRefObject<(() => Promise<void>) | null>,
  setLocalView: Dispatch<SetStateAction<BridgeLocalFolderView | null>>,
) {
  const {
    includeNestedJpgs, setIncludeNestedJpgs, localRoot, selectionSourceRef, rootRef, setRemoteLoadProgress, setAwaitingFolderScan, setExecutionMode, setScanStatus,
    setScanError, setToolKey, setSceneReviewOpen, resetSelectionState, setRatings, setRatingEdits, setColorLabels,
    setExcludedIds, setScan, setRemoteFolder, setBreadcrumbs, setRestoreTrail, setRestoreMessage, resetAdobeMarks,
    setAnchorId, setFocusedId, setPreviewSize, setFileFilter, setCurrentLocalFolder, setRawMatchFolderPath,
    setRawMatchDefaultFolder, setRawMatchFolderCandidates, setJpgRatingsByName, setJpgColorLabelsByName,
    rememberPublishedRatings,
  } = bindings;
  const activate = useCallback((
    trail: BridgeFolderTrailItem[], directory: FileSystemDirectoryHandle | null, view: BridgeLocalFolderView, preserveFileFilter = false,
  ) => {
    setLocalView(view);
    setExecutionMode("LOCAL_DIRECT");
    setRemoteFolder(null);
    setBreadcrumbs(trail);
    setRestoreTrail([]);
    setRestoreMessage("");
    resetAdobeMarks();
    setAnchorId(null);
    setFocusedId(null);
    setPreviewSize(undefined);
    if (!preserveFileFilter) setFileFilter("all");
    setCurrentLocalFolder(directory);
    setRawMatchFolderPath(trail.map((item) => item.name).join(" / "));
    setRawMatchDefaultFolder(bridgeRawMatchDefaultFolder(trail));
    setRawMatchFolderCandidates(bridgeRawMatchFolderCandidates(trail));
    setAwaitingFolderScan(false);
  }, [
    resetAdobeMarks, setAnchorId, setAwaitingFolderScan, setBreadcrumbs, setCurrentLocalFolder,
    setExecutionMode, setFileFilter, setFocusedId, setLocalView, setPreviewSize, setRawMatchDefaultFolder,
    setRawMatchFolderCandidates, setRawMatchFolderPath, setRemoteFolder, setRestoreMessage, setRestoreTrail,
  ]);

  const begin = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const generation = ++loadGenerationRef.current;
    setAwaitingFolderScan(true);
    setRemoteLoadProgress(null);
    setScanStatus("loading");
    setScanError(undefined);
    setToolKey(undefined);
    setSceneReviewOpen(false);
    const root = rootRef.current;
    if (root && !root.contains(document.activeElement)) root.focus({ preventScroll: true });
    return { signal: controller.signal, current: () => !controller.signal.aborted && generation === loadGenerationRef.current };
  }, [abortRef, loadGenerationRef, rootRef, setAwaitingFolderScan, setRemoteLoadProgress, setScanError, setScanStatus, setSceneReviewOpen, setToolKey]);

  const failure = useCallback((error: unknown) => {
    console.error("[olivia-bridge] Failed to read local folder", error);
    setAwaitingFolderScan(false);
    setScanStatus("error");
    setScanError(error instanceof Error ? error.message : "폴더를 읽지 못했습니다.");
  }, [setAwaitingFolderScan, setScanError, setScanStatus]);

  const loadDirectory = useCallback(async function load(
    directory: FileSystemDirectoryHandle,
    trail: BridgeFolderTrailItem[],
    nestedJpgs?: boolean,
  ) {
    const diagnostics = createBridgeLocalDiagnostics();
    const view: BridgeLocalFolderView = {
      id: crypto.randomUUID(), openedAt: Date.now(), directory, nestedJpgs: nestedJpgs ?? includeNestedJpgs,
      verifying: false, scrollTop: 0, marks: {}, diagnostics,
    };
    const { signal, current } = begin();
    retryRef.current = () => load(directory, trail, nestedJpgs);

    try {
      const folderPath = trail.map((item) => item.name).join(" / ");
      const selectionSource = readBridgeFolderSelectionSource(
        localStorage,
        trail.map((item) => item.name).join("/"),
        localRoot === trail[0]?.handle ? selectionSourceRef.current : undefined,
      );

      const cached = await readBridgeLocalFolderSnapshot(directory).catch(() => null);
      if (!current()) return;
      const identity = cached?.id ?? view.id;
      const nested = nestedJpgs ?? cached?.nestedJpgs ?? includeNestedJpgs;
      const canShowCache = cached?.nestedJpgs === nested;
      const scrollTop = cached ? await readBridgeScrollTop(identity).catch(() => 0) : 0;
      if (!current()) return;
      const localView: BridgeLocalFolderView = {
        ...view, cacheIdentity: identity, nestedJpgs: nested, marks: cached?.marks ?? {},
        verifying: canShowCache, scrollTop,
      };
      let activated = false;
      const shownPhotoIds = new Set<string>();
      const showScan = (scan: BridgeFolderScan) => {
        if (!current()) return;
        const newJpgs = scan.jpgs.filter((photo) => !shownPhotoIds.has(photo.id));
        for (const photo of newJpgs) shownPhotoIds.add(photo.id);
        if (!activated) {
          activated = true;
          const storedMarks = readBridgeLocalFolderMarks(localStorage, folderPath, scan);
          activate(trail, directory, localView, nestedJpgs !== undefined);
          setIncludeNestedJpgs?.(nested);
          resetSelectionState(selectionSource);
          setRatings(storedMarks.ratings);
          setRatingEdits(storedMarks.ratingEdits);
          setColorLabels(storedMarks.colorLabels);
          setExcludedIds(storedMarks.excludedIds);
        } else if (newJpgs.length) {
          const storedMarks = readBridgeLocalFolderMarks(localStorage, folderPath, { ...scan, jpgs: newJpgs });
          setRatings((current) => ({ ...current, ...storedMarks.ratings }));
          setRatingEdits((current) => ({ ...current, ...storedMarks.ratingEdits }));
          setColorLabels((current) => ({ ...current, ...storedMarks.colorLabels }));
          setExcludedIds((current) => new Set([...current, ...storedMarks.excludedIds]));
        }
        setScan(scan);
      };
      if (canShowCache) showScan(cached.scan);
      const snapshot = await loadLocalBridgeFolderSnapshot({
        directory,
        trail,
        includeNestedJpgs: nested,
        storage: localStorage,
        localOptions: {
          signal,
          thumbnailFolderKey: identity,
          trackSidecars: true,
          deferSidecarReads: true,
          // Keep a warm listing in place until the new scan confirms all entries.
          onBatch: (batch) => {
            if (!canShowCache && (activated || batch.jpgs.length || batch.raws.length || batch.sidecars.length)) showScan(batch);
          },
        },
      });
      if (!current()) return;
      showScan(snapshot.scan);
      const presentIds = new Set([...snapshot.scan.jpgs, ...snapshot.scan.raws].map(({ id }) => id));
      const existingMarks = Object.fromEntries(Object.entries(localView.marks).filter(([id]) => presentIds.has(id)));
      setLocalView({ ...localView, verifying: false, marks: existingMarks });
      rememberPublishedRatings(snapshot.marks.ratings);
      setJpgRatingsByName(snapshot.marksByName.ratings, { overwrite: true });
      setJpgColorLabelsByName(snapshot.marksByName.colorLabels, { overwrite: true });
      diagnostics.listComplete();
      // Cache persistence is independent of first paint and useful without Adobe selection.
      void saveBridgeLocalFolderSnapshot({
        id: identity, directory, directoryName: directory.name.normalize("NFC"), nestedJpgs: nested,
        openedAt: localView.openedAt, scan: snapshot.scan, marks: existingMarks,
      }).catch((error) => console.warn("[olivia-bridge] Failed to save folder listing", error));
      setScanStatus("ready");
      void saveBridgeFolderTrail(trail).catch((error) => console.warn("[olivia-bridge] Failed to remember folder", error));
    } catch (error) {
      if (current()) failure(error);
    }
  }, [
    activate, begin, failure, includeNestedJpgs, localRoot, rememberPublishedRatings, resetSelectionState, retryRef, selectionSourceRef, setColorLabels, setExcludedIds,
    setIncludeNestedJpgs, setJpgColorLabelsByName, setJpgRatingsByName, setLocalView,
    setRatingEdits, setRatings, setScan, setScanStatus,
  ]);

  const loadDroppedFiles = useCallback(async function load(handles: FileSystemFileHandle[]) {
    if (!handles.length) return;
    const diagnostics = createBridgeLocalDiagnostics();
    const view: BridgeLocalFolderView = {
      id: crypto.randomUUID(), openedAt: Date.now(), nestedJpgs: false, verifying: false, scrollTop: 0, marks: {},
      droppedFileCount: handles.length, diagnostics,
    };
    const { signal, current } = begin();
    retryRef.current = () => load(handles);
    try {
      const scan = await scanDroppedBridgeFiles(handles, view.id, signal);
      if (!current()) return;
      activate([], null, view);
      resetSelectionState("olivia");
      setRatings({});
      setRatingEdits({});
      setColorLabels({});
      setExcludedIds(new Set());
      setJpgRatingsByName({}, { overwrite: true });
      setJpgColorLabelsByName({}, { overwrite: true });
      setScan(scan);
      setFocusedId(scan.jpgs[0]?.id ?? null);
      diagnostics.listComplete();
      setScanStatus("ready");
    } catch (error) {
      if (current()) failure(error);
    }
  }, [
    activate, begin, failure, resetSelectionState, retryRef, setColorLabels, setExcludedIds, setFocusedId,
    setJpgColorLabelsByName, setJpgRatingsByName, setRatingEdits, setRatings, setScan, setScanStatus,
  ]);

  return { loadDirectory, loadDroppedFiles };
}
