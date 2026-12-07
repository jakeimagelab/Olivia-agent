"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import type { BridgeLocalFolderView } from "@/lib/photo-bridge/localFolderView";
import { saveBridgeLocalFolderSnapshot, type CachedBridgeMarks } from "@/lib/photo-bridge/recentFolder";
import { collectLocalBridgeMarks, type BridgeLocalMarkPriority } from "@/lib/selectMatch/bridgeMarkCollector";
import type { BridgeFolderScan } from "@/lib/photo-bridge/bridgeFiles";
import {
  projectAdobeBridgeMarks,
  type AdobeBridgeMarkProjection,
} from "@/lib/photo-bridge/adobeMarkProjection";
import { loadRemoteBridgeRatings, type RemoteBridgeRating } from "@/lib/photo-bridge/remoteRatings";
import type { BridgeColorLabels } from "@/lib/photo-bridge/labels";
import type { BridgeSelectionSource } from "@/lib/photo-bridge/toolLinkage";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";
import type { AdobeBridgeMark } from "@/lib/selectMatch/bridgeRating";

export type OliviaBridgeAdobeMarkStatus = {
  read: number;
  total: number;
  rated: number;
  colored: number;
  failed: number;
  failedFileNames: string[];
  firstError: string | null;
};

const EMPTY_ADOBE_MARK_STATUS: OliviaBridgeAdobeMarkStatus = {
  read: 0,
  total: 0,
  rated: 0,
  colored: 0,
  failed: 0,
  failedFileNames: [],
  firstError: null,
};

type UseOliviaBridgeAdobeMarksOptions = {
  localView: BridgeLocalFolderView | null;
  visibleMarkIds: RefObject<readonly string[]>;
  remoteFolder: RemoteNasSelection | null;
  scan: BridgeFolderScan;
  scanStatus: "idle" | "restoring" | "loading" | "ready" | "error";
  selectionSource: BridgeSelectionSource;
  selectionSourceRef: RefObject<BridgeSelectionSource>;
  manualSelectedIdsRef: RefObject<Set<string>>;
  commitSelectedIds: (manual: ReadonlySet<string>, adobe: ReadonlySet<string>) => void;
  publishRatingsForSource: (source: BridgeSelectionSource, adobeRatings: Record<string, number>) => void;
};

type LocalMarkTask = { controller: AbortController; priority: BridgeLocalMarkPriority };

export function useOliviaBridgeAdobeMarks({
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
}: UseOliviaBridgeAdobeMarksOptions) {
  const generationRef = useRef(0);
  const [adobeRatings, setAdobeRatings] = useState<Record<string, number>>({});
  const [adobeColorLabels, setAdobeColorLabels] = useState<BridgeColorLabels>({});
  const [rawAdobeMarks, setRawAdobeMarks] = useState<Record<string, AdobeBridgeMark>>({});
  const [adobeSelectionLoading, setAdobeSelectionLoading] = useState(false);
  const [remoteMarkCompletedPath, setRemoteMarkCompletedPath] = useState<string>();
  const remoteTask = useRef<AbortController | null>(null);
  const remoteManifest = useRef({ jpgs: scan.jpgs, raws: scan.raws });
  useEffect(() => { remoteManifest.current = { jpgs: scan.jpgs, raws: scan.raws }; }, [scan.jpgs, scan.raws]);
  const [localMarkCompletedId, setLocalMarkCompletedId] = useState<string>();
  const markTask = useRef<LocalMarkTask | null>(null);
  const previewTask = useRef<AbortController | null>(null);
  const urgentMarks = useRef(false);
  const lastLocalMarks = useRef<{ id: string; marks: CachedBridgeMarks } | null>(null);
  const [adobeMarkStatus, setAdobeMarkStatus] = useState<OliviaBridgeAdobeMarkStatus>(EMPTY_ADOBE_MARK_STATUS);

  const resetAdobeMarks = useCallback(() => {
    generationRef.current += 1;
    remoteTask.current?.abort();
    setRemoteMarkCompletedPath(undefined);
    markTask.current?.controller.abort();
    markTask.current = null;
    previewTask.current?.abort();
    previewTask.current = null;
    lastLocalMarks.current = null;
    urgentMarks.current = false;
    setLocalMarkCompletedId(undefined);
    setAdobeRatings({});
    setAdobeColorLabels({});
    setRawAdobeMarks({});
    setAdobeSelectionLoading(false);
    setAdobeMarkStatus(EMPTY_ADOBE_MARK_STATUS);
  }, []);

  const restoreAdobeMarks = useCallback((ratings: Record<string, number>, colors: BridgeColorLabels) => {
    setAdobeRatings(ratings);
    setAdobeColorLabels(colors);
  }, []);

  const applyProjection = useCallback((
    projection: AdobeBridgeMarkProjection,
    status: OliviaBridgeAdobeMarkStatus,
  ) => {
    setAdobeRatings(projection.ratings);
    setAdobeColorLabels(projection.colorLabels);
    setRawAdobeMarks(projection.rawMarks);
    setAdobeMarkStatus(status);
    publishRatingsForSource(selectionSourceRef.current, projection.ratings);
    commitSelectedIds(manualSelectedIdsRef.current, projection.selectedIds);
  }, [commitSelectedIds, manualSelectedIdsRef, publishRatingsForSource, selectionSourceRef]);

  const projectionRef = useRef(applyProjection);
  useEffect(() => { projectionRef.current = applyProjection; }, [applyProjection]);

  const remotePath = remoteFolder?.path;
  const syncRemoteMarks = useCallback(async (signal?: AbortSignal) => {
    if (!remotePath || selectionSourceRef.current === "olivia") return;
    remoteTask.current?.abort();
    const controller = new AbortController();
    remoteTask.current = controller;
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const generation = ++generationRef.current;
    const { jpgs, raws } = remoteManifest.current;
    setRemoteMarkCompletedPath(undefined);
    setAdobeSelectionLoading(true);
    try {
      const pending = new Map(jpgs.map((photo) => [photo.id, photo]));
      const byPath = new Map(jpgs.map((photo) => [photo.relativePath, photo.id]));
      const marks = new Map<string, RemoteBridgeRating>();
      let read = 0;
      while (pending.size) {
        combined.throwIfAborted();
        const visible = visibleMarkIds.current.flatMap((id) => pending.get(id) ?? []);
        const batch = (visible.length ? visible : [...pending.values()]).slice(0, visible.length ? 64 : 180);
        const result = await loadRemoteBridgeRatings(remotePath, {
          signal: combined, photoPaths: batch.map((photo) => photo.relativePath), pollIntervalMs: 650,
        });
        combined.throwIfAborted();
        if (generation !== generationRef.current) return;
        if (!result.scoped) {
          // Older workers return their full result. Keep their behavior while workers are updated.
          const projected = projectAdobeBridgeMarks(jpgs, raws, new Map(result.ratings.map((item) => [item.key, item])));
          projectionRef.current(projected, { ...EMPTY_ADOBE_MARK_STATUS, read: result.scanned, total: result.scanned,
            rated: Object.keys(projected.ratings).length, colored: Object.keys(projected.colorLabels).length });
          break;
        }
        for (const photo of batch) pending.delete(photo.id);
        for (const mark of result.ratings) {
          const id = mark.relativePath ? byPath.get(mark.relativePath) : undefined;
          if (id) marks.set(id, mark);
        }
        read += batch.length;
        const projected = projectAdobeBridgeMarks(jpgs, raws, marks, "id");
        projectionRef.current(projected, { ...EMPTY_ADOBE_MARK_STATUS, read, total: jpgs.length,
          rated: Object.keys(projected.ratings).length, colored: Object.keys(projected.colorLabels).length });
      }
      if (!combined.aborted && generation === generationRef.current) setRemoteMarkCompletedPath(remotePath);
    } catch (error) {
      if (combined.aborted || generation !== generationRef.current) return;
      console.error("[olivia-bridge] Failed to sync remote Adobe Bridge ratings", error);
      setAdobeMarkStatus((current) => ({ ...current, failed: Math.max(1, current.failed),
        firstError: error instanceof Error ? error.message : String(error) }));
    } finally {
      if (generation === generationRef.current) setAdobeSelectionLoading(false);
      if (remoteTask.current === controller) remoteTask.current = null;
    }
  }, [remotePath, selectionSourceRef, visibleMarkIds]);

  const projectLocal = useCallback((marks: CachedBridgeMarks) => projectAdobeBridgeMarks(
    scan.jpgs, scan.raws, new Map(Object.entries(marks).map(([id, entry]) => [id, entry.mark])), "id",
  ), [scan.jpgs, scan.raws]);
  const syncLocalMarks = useCallback(async (refresh = false) => {
    if (!localView || scanStatus !== "ready" || selectionSourceRef.current === "olivia" || markTask.current) return;
    previewTask.current?.abort();
    previewTask.current = null;
    const task: LocalMarkTask = { controller: new AbortController(), priority: { urgent: urgentMarks.current || refresh } };
    markTask.current = task;
    const { signal } = task.controller;
    const persisted = lastLocalMarks.current?.id === localView.id ? lastLocalMarks.current.marks : localView.marks;
    const { directory, cacheIdentity } = localView;
    const save = (marks: CachedBridgeMarks) => {
      if (!directory || !cacheIdentity) return;
      void saveBridgeLocalFolderSnapshot({
        id: cacheIdentity, directory, directoryName: directory.name.normalize("NFC"),
        nestedJpgs: localView.nestedJpgs, openedAt: localView.openedAt,
        scan, marks: { ...marks },
      }).catch((error) => console.warn("[olivia-bridge] Failed to save Adobe marks", error));
    };
    setLocalMarkCompletedId(undefined);
    setAdobeSelectionLoading(true);
    try {
      let lastRead = Object.keys(persisted).length;
      let savedPartially = false;
      const found = await collectLocalBridgeMarks([...scan.jpgs, ...scan.raws], {
        cached: persisted,
        refresh,
        signal,
        priority: task.priority,
        visibleIds: () => visibleMarkIds.current,
        onProgress: (partial, status) => {
          if (signal.aborted) return;
          projectionRef.current(projectLocal(partial), status);
          if (status.read > lastRead && status.read < status.total && (!savedPartially || status.read - lastRead >= 800)) {
            lastRead = status.read;
            savedPartially = true;
            save(partial);
          }
        },
      });
      if (signal.aborted) return;
      lastLocalMarks.current = { id: localView.id, marks: found.marks };
      save(found.marks);
      if (!found.status.failed) setLocalMarkCompletedId(localView.id);
      localView.diagnostics.marksComplete();
    } catch (error) {
      if (signal.aborted) return;
      setAdobeMarkStatus((status) => ({
        ...status, failed: Math.max(status.failed, 1), firstError: error instanceof Error ? error.message : String(error),
      }));
    } finally {
      if (markTask.current === task) {
        markTask.current = null;
        setAdobeSelectionLoading(false);
      }
    }
  }, [localView, projectLocal, scan, scanStatus, selectionSourceRef, visibleMarkIds]);

  const prioritizeLocalMarks = useCallback(() => {
    urgentMarks.current = true;
    if (markTask.current) {
      markTask.current.priority.urgent = true;
      markTask.current.priority.wake?.();
    }
  }, []);

  const syncAdobeBridgeSelection = useCallback(async () => {
    if (localView) {
      prioritizeLocalMarks();
      await syncLocalMarks(true);
    } else await syncRemoteMarks();
  }, [localView, prioritizeLocalMarks, syncLocalMarks, syncRemoteMarks]);

  useEffect(() => {
    if (!localView || !localView.verifying || scanStatus !== "loading" || selectionSource === "olivia") return;
    const projection = projectLocal(localView.marks);
    projectionRef.current(projection, {
      ...EMPTY_ADOBE_MARK_STATUS, read: Object.keys(localView.marks).length, total: scan.jpgs.length + scan.raws.length,
      rated: Object.keys(projection.ratings).length, colored: Object.keys(projection.colorLabels).length,
    });
  }, [localView, projectLocal, scan.jpgs.length, scan.raws.length, scanStatus, selectionSource]);

  useEffect(() => {
    if (!localView || localView.verifying || scanStatus !== "loading" || selectionSource === "olivia" || previewTask.current) return;
    const cached = lastLocalMarks.current?.id === localView.id ? lastLocalMarks.current.marks : {};
    const visible = new Set(visibleMarkIds.current);
    const photos = scan.jpgs.filter((photo) => visible.has(photo.id) && !cached[photo.id]);
    if (!photos.length) return;

    const controller = new AbortController();
    previewTask.current = controller;
    void collectLocalBridgeMarks(photos, {
      cached: {},
      refresh: false,
      signal: controller.signal,
      priority: { urgent: true },
      visibleIds: () => visibleMarkIds.current,
      onProgress: () => undefined,
    }).then(({ marks, status }) => {
      if (controller.signal.aborted) return;
      const merged = { ...cached, ...marks };
      lastLocalMarks.current = { id: localView.id, marks: merged };
      const projection = projectLocal(merged);
      projectionRef.current(projection, {
        ...status,
        total: scan.jpgs.length + scan.raws.length,
        read: Object.keys(merged).length,
        rated: Object.keys(projection.ratings).length,
        colored: Object.keys(projection.colorLabels).length,
      });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) console.warn("[olivia-bridge] Failed to read visible Adobe marks", error);
    }).finally(() => {
      if (previewTask.current === controller) previewTask.current = null;
    });
  }, [localView, projectLocal, scan.jpgs, scan.raws.length, scanStatus, selectionSource, visibleMarkIds]);

  useEffect(() => {
    if (selectionSource === "olivia") {
      remoteTask.current?.abort();
      markTask.current?.controller.abort();
      markTask.current = null;
      previewTask.current?.abort();
      previewTask.current = null;
      setAdobeSelectionLoading(false);
      return;
    }
    if (!localView || scanStatus !== "ready") return;
    void syncLocalMarks();
    // Read a folder's snapshot once. Sorting/grouping the same files does not restart those reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localView?.id, scanStatus, selectionSource]);

  useEffect(() => {
    if (scanStatus !== "ready" || selectionSource === "olivia") return;
    const refresh = () => {
      if (localView) void syncLocalMarks(true);
      else void syncRemoteMarks();
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [localView, scanStatus, selectionSource, syncLocalMarks, syncRemoteMarks]);

  useEffect(() => {
    if (localView || scanStatus !== "ready" || selectionSource === "olivia") return;
    const controller = new AbortController();
    void syncRemoteMarks(controller.signal);
    return () => controller.abort();
  }, [localView, scanStatus, selectionSource, syncRemoteMarks]);

  useEffect(() => () => {
    remoteTask.current?.abort();
    markTask.current?.controller.abort();
    previewTask.current?.abort();
  }, []);

  return {
    adobeRatings,
    adobeColorLabels,
    rawAdobeMarks,
    adobeSelectionLoading,
    adobeMarkStatus,
    resetAdobeMarks,
    restoreAdobeMarks,
    syncAdobeBridgeSelection,
    prioritizeLocalMarks,
    remoteMarksReady: Boolean(remotePath && remoteMarkCompletedPath === remotePath),
    localMarksReady: Boolean(localView && localView.id === localMarkCompletedId && scanStatus === "ready"),
  };
}
