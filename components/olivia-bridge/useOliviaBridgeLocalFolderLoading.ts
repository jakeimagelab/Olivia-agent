"use client";

import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";

import type { OliviaBridgeFolderLoadingBindings } from "@/components/olivia-bridge/oliviaBridgeFolderLoadingTypes";
import { scanDroppedBridgeFiles, type BridgeFolderScan } from "@/lib/photo-bridge/bridgeFiles";
import { loadLocalBridgeFolderSnapshot } from "@/lib/photo-bridge/folderLoader";
import { readBridgeFolderMarks, readBridgeFolderSelectionSource } from "@/lib/photo-bridge/folderSession";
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

const EMPTY_SCAN: BridgeFolderScan = {
  folders: [], jpgs: [], raws: [], sidecars: [], ignoredCount: 0, nestedJpgCount: 0, unreadableFolderCount: 0,
};

export function useOliviaBridgeLocalFolderLoading(
  bindings: OliviaBridgeFolderLoadingBindings,
  loadGenerationRef: MutableRefObject<number>,
  abortRef: MutableRefObject<AbortController | null>,
  setLocalView: Dispatch<SetStateAction<BridgeLocalFolderView | null>>,
) {
  const {
    includeNestedJpgs, setIncludeNestedJpgs, rootRef, setRemoteLoadProgress, setExecutionMode, setScanStatus,
    setScanError, setToolKey, setSceneReviewOpen, resetSelectionState, setRatings, setRatingEdits, setColorLabels,
    setExcludedIds, setScan, setRemoteFolder, setBreadcrumbs, setRestoreTrail, setRestoreMessage, resetAdobeMarks,
    setAnchorId, setFocusedId, setPreviewSize, setFileFilter, setCurrentLocalFolder, setRawMatchFolderPath,
    setRawMatchDefaultFolder, setRawMatchFolderCandidates, setJpgRatingsByName, setJpgColorLabelsByName,
    rememberPublishedRatings,
  } = bindings;
  const retryRef = useRef<(() => Promise<void>) | null>(null);

  const begin = useCallback((
    trail: BridgeFolderTrailItem[], directory: FileSystemDirectoryHandle | null, view: BridgeLocalFolderView,
  ) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const generation = ++loadGenerationRef.current;
    setLocalView(view);
    setRemoteLoadProgress(null);
    setExecutionMode("LOCAL_DIRECT");
    setScanStatus("loading");
    setScanError(undefined);
    setToolKey(undefined);
    setSceneReviewOpen(false);
    setRemoteFolder(null);
    setBreadcrumbs(trail);
    setScan(EMPTY_SCAN);
    setRestoreTrail([]);
    setRestoreMessage("");
    resetAdobeMarks();
    setAnchorId(null);
    setFocusedId(null);
    setPreviewSize(undefined);
    setFileFilter("all");
    setCurrentLocalFolder(directory);
    rootRef.current?.focus({ preventScroll: true });
    setRawMatchFolderPath(trail.map((item) => item.name).join(" / "));
    setRawMatchDefaultFolder(bridgeRawMatchDefaultFolder(trail));
    setRawMatchFolderCandidates(bridgeRawMatchFolderCandidates(trail));
    return { signal: controller.signal, current: () => !controller.signal.aborted && generation === loadGenerationRef.current };
  }, [
    abortRef, loadGenerationRef, resetAdobeMarks, rootRef, setAnchorId, setBreadcrumbs, setCurrentLocalFolder,
    setExecutionMode, setFileFilter, setFocusedId, setLocalView, setPreviewSize, setRawMatchDefaultFolder,
    setRawMatchFolderCandidates, setRawMatchFolderPath, setRemoteFolder, setRemoteLoadProgress, setRestoreMessage,
    setRestoreTrail, setScan, setScanError, setScanStatus, setSceneReviewOpen, setToolKey,
  ]);

  const failure = useCallback((error: unknown) => {
    console.error("[olivia-bridge] Failed to read local folder", error);
    setScanStatus("error");
    setScanError(error instanceof Error ? error.message : "폴더를 읽지 못했습니다.");
  }, [setScanError, setScanStatus]);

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
    const { signal, current } = begin(trail, directory, view);
    retryRef.current = () => load(directory, trail, nestedJpgs);
    let focusedFirst = false;
    const showScan = (scan: BridgeFolderScan) => {
      if (!current()) return;
      setScan(scan);
      if (!focusedFirst && scan.jpgs.length) {
        focusedFirst = true;
        setFocusedId(scan.jpgs[0].id);
      }
    };

    try {
      const folderPath = trail.map((item) => item.name).join(" / ");
      const storedMarks = readBridgeFolderMarks(localStorage, folderPath);
      resetSelectionState(readBridgeFolderSelectionSource(localStorage, trail.map((item) => item.name).join("/")));
      setRatings(storedMarks.ratings);
      setRatingEdits(storedMarks.ratingEdits);
      setColorLabels(storedMarks.colorLabels);
      setExcludedIds(storedMarks.excludedIds);

      const cached = await readBridgeLocalFolderSnapshot(directory).catch(() => null);
      if (!current()) return;
      const identity = cached?.id ?? view.id;
      const nested = nestedJpgs ?? cached?.nestedJpgs ?? includeNestedJpgs;
      const canShowCache = cached?.nestedJpgs === nested;
      const scrollTop = cached ? await readBridgeScrollTop(identity).catch(() => 0) : 0;
      if (!current()) return;
      setIncludeNestedJpgs?.(nested);
      const localView: BridgeLocalFolderView = {
        ...view, cacheIdentity: identity, nestedJpgs: nested, marks: cached?.marks ?? {},
        verifying: canShowCache, scrollTop,
      };
      setLocalView(localView);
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
          // Keep a warm listing in place until the new scan confirms all entries.
          onBatch: (batch) => { if (!canShowCache) showScan(batch); },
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
    begin, failure, includeNestedJpgs, rememberPublishedRatings, resetSelectionState, setColorLabels, setExcludedIds,
    setFocusedId, setIncludeNestedJpgs, setJpgColorLabelsByName, setJpgRatingsByName, setLocalView,
    setRatingEdits, setRatings, setScan, setScanStatus,
  ]);

  const loadDroppedFiles = useCallback(async function load(handles: FileSystemFileHandle[]) {
    if (!handles.length) return;
    const diagnostics = createBridgeLocalDiagnostics();
    const view: BridgeLocalFolderView = {
      id: crypto.randomUUID(), openedAt: Date.now(), nestedJpgs: false, verifying: false, scrollTop: 0, marks: {},
      droppedFileCount: handles.length, diagnostics,
    };
    const { signal, current } = begin([], null, view);
    retryRef.current = () => load(handles);
    resetSelectionState("olivia");
    setRatings({});
    setRatingEdits({});
    setColorLabels({});
    setExcludedIds(new Set());
    setJpgRatingsByName({}, { overwrite: true });
    setJpgColorLabelsByName({}, { overwrite: true });
    try {
      const scan = await scanDroppedBridgeFiles(handles, view.id, signal);
      if (!current()) return;
      setScan(scan);
      setFocusedId(scan.jpgs[0]?.id ?? null);
      diagnostics.listComplete();
      setScanStatus("ready");
    } catch (error) {
      if (current()) failure(error);
    }
  }, [
    begin, failure, resetSelectionState, setColorLabels, setExcludedIds, setFocusedId,
    setJpgColorLabelsByName, setJpgRatingsByName, setRatingEdits, setRatings, setScan, setScanStatus,
  ]);

  const retryLocalLoad = useCallback(() => { void retryRef.current?.(); }, []);
  return { loadDirectory, loadDroppedFiles, retryLocalLoad };
}
