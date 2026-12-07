"use client";

import { useCallback, useRef, type MutableRefObject } from "react";

import type { OliviaBridgeFolderLoadingBindings } from "@/components/olivia-bridge/oliviaBridgeFolderLoadingTypes";
import type { BridgeFolderScan } from "@/lib/photo-bridge/bridgeFiles";
import { loadRemoteBridgeFolderSnapshot } from "@/lib/photo-bridge/folderLoader";
import { readBridgeFolderMarks, readBridgeFolderSelectionSource } from "@/lib/photo-bridge/folderSession";
import {
  projectBridgeColorLabelsByName,
  projectBridgeRatingsByName,
} from "@/lib/photo-bridge/selectionProjection";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";

const EMPTY_SCAN: BridgeFolderScan = {
  folders: [],
  jpgs: [],
  raws: [],
  sidecars: [],
  ignoredCount: 0,
  nestedJpgCount: 0,
  unreadableFolderCount: 0,
};
const REMOTE_FOLDER_CACHE_TTL = 30_000;
const MAX_CACHED_REMOTE_FOLDERS = 5;

export function useOliviaBridgeRemoteFolderLoading(
  bindings: OliviaBridgeFolderLoadingBindings,
  loadGenerationRef: MutableRefObject<number>,
  abortRef: MutableRefObject<AbortController | null>,
  retryRef: MutableRefObject<(() => Promise<void>) | null>,
) {
  const {
    rootRef,
    setRemoteLoadProgress,
    setAwaitingFolderScan,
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
    setCurrentLocalFolder,
    setRawMatchFolderPath,
    setJpgRatingsByName,
    setJpgColorLabelsByName,
    rememberPublishedRatings,
  } = bindings;
  const snapshots = useRef(new Map<string, { jpgs: BridgeFolderScan["jpgs"]; loadedAt: number }>());

  return useCallback(async function load(selection: RemoteNasSelection, onActivate: () => void, refresh = false) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const generation = ++loadGenerationRef.current;
    const current = () => !controller.signal.aborted && generation === loadGenerationRef.current;
    retryRef.current = () => load(selection, onActivate, true);
    setAwaitingFolderScan(true);
    setRemoteLoadProgress(null);
    setScanStatus("loading");
    setScanError(undefined);
    setToolKey(undefined);
    setSceneReviewOpen(false);
    const root = rootRef.current;
    if (root && !root.contains(document.activeElement)) root.focus({ preventScroll: true });

    const cache = snapshots.current;
    const cached = cache.get(selection.path);
    if (cached) {
      cache.delete(selection.path);
      cache.set(selection.path, cached);
    }

    try {
      const nextSelectionSource = readBridgeFolderSelectionSource(localStorage, selection.path);
      let activated = false;
      const showScan = (jpgs: BridgeFolderScan["jpgs"]) => {
        if (!current()) return;
        if (!activated) {
          activated = true;
          onActivate();
          setRemoteFolder(selection);
          setBreadcrumbs([]);
          setRestoreTrail([]);
          setRestoreMessage("");
          setCurrentLocalFolder(null);
          setRawMatchFolderPath(selection.path);
          resetSelectionState(nextSelectionSource);
          resetAdobeMarks();
          setAnchorId(null);
          setFocusedId(null);
          setPreviewSize(undefined);
          const stored = readBridgeFolderMarks(localStorage, selection.path);
          setRatings(stored.ratings);
          setRatingEdits(stored.ratingEdits);
          setColorLabels(stored.colorLabels);
          setExcludedIds(stored.excludedIds);
          setAwaitingFolderScan(false);
        }
        setScan((previous) => {
          const cachedImages = new Map(previous.jpgs.filter((photo) => photo.thumbnailUrl).map((photo) => [photo.id, photo.thumbnailUrl]));
          return { ...EMPTY_SCAN, jpgs: jpgs.map((photo) => ({ ...photo, thumbnailUrl: cachedImages.get(photo.id) ?? photo.thumbnailUrl })) };
        });
      };
      const finish = (jpgs: BridgeFolderScan["jpgs"]) => {
        showScan(jpgs);
        const stored = readBridgeFolderMarks(localStorage, selection.path);
        rememberPublishedRatings(stored.ratings);
        setJpgRatingsByName(projectBridgeRatingsByName(jpgs, stored.ratings), { overwrite: true });
        setJpgColorLabelsByName(projectBridgeColorLabelsByName(jpgs, stored.colorLabels), { overwrite: true });
        setScanStatus("ready");
        setRemoteLoadProgress(null);
      };
      if (cached) {
        if (!refresh && Date.now() - cached.loadedAt < REMOTE_FOLDER_CACHE_TTL) {
          finish(cached.jpgs);
          return;
        }
        showScan(cached.jpgs);
      }
      const snapshot = await loadRemoteBridgeFolderSnapshot({
        selection,
        storage: localStorage,
        selectionSource: nextSelectionSource,
        signal: controller.signal,
        onProgress: (progress) => {
          if (!current()) return;
          if (!cached) showScan(progress.jpgs);
          setRemoteLoadProgress({ received: progress.received, total: progress.total });
        },
      });
      if (!current()) return;
      cache.set(selection.path, { jpgs: snapshot.jpgs, loadedAt: Date.now() });
      if (cache.size > MAX_CACHED_REMOTE_FOLDERS) cache.delete(cache.keys().next().value!);
      finish(snapshot.jpgs);
    } catch (error) {
      if (!current()) return;
      console.error("[olivia-bridge] Failed to read remote folder", error);
      setAwaitingFolderScan(false);
      setScanStatus("error");
      setRemoteLoadProgress(null);
      setScanError(error instanceof Error ? error.message : "원격 썸네일을 읽지 못했습니다.");
    }
  }, [
    abortRef,
    loadGenerationRef,
    rememberPublishedRatings,
    resetAdobeMarks,
    resetSelectionState,
    retryRef,
    rootRef,
    setAnchorId,
    setAwaitingFolderScan,
    setBreadcrumbs,
    setColorLabels,
    setCurrentLocalFolder,
    setExcludedIds,
    setFocusedId,
    setJpgColorLabelsByName,
    setJpgRatingsByName,
    setPreviewSize,
    setRatingEdits,
    setRatings,
    setRawMatchFolderPath,
    setRemoteFolder,
    setRemoteLoadProgress,
    setRestoreTrail,
    setRestoreMessage,
    setScan,
    setScanError,
    setScanStatus,
    setSceneReviewOpen,
    setToolKey,
  ]);
}
