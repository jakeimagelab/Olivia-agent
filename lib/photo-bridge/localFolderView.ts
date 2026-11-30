import type { CachedBridgeMarks } from "@/lib/photo-bridge/recentFolder";

export type BridgeLocalDiagnostics = {
  firstList: () => void;
  firstThumbnail: (cached: boolean) => void;
  listComplete: () => void;
  marksComplete: () => void;
};

export function createBridgeLocalDiagnostics(): BridgeLocalDiagnostics {
  const started = performance.now();
  let firstListMs: number | null = null;
  let listCompleteMs: number | null = null;
  let firstThumbnailMs: number | null = null;
  let marksCompleteMs: number | null = null;
  let hits = 0;
  let thumbnails = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const elapsed = () => Math.round(performance.now() - started);
  const log = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      console.info("[olivia-bridge] local folder", {
        firstListMs, listCompleteMs, firstThumbnailMs,
        thumbnailCacheHitRate: thumbnails ? Math.round(hits / thumbnails * 100) : 0,
        marksCompleteMs,
      });
    }, 200);
  };
  return {
    firstList() { firstListMs ??= elapsed(); log(); },
    firstThumbnail(cached) {
      firstThumbnailMs ??= elapsed();
      thumbnails += 1;
      if (cached) hits += 1;
      log();
    },
    listComplete() { listCompleteMs = elapsed(); log(); },
    marksComplete() { marksCompleteMs = elapsed(); log(); },
  };
}

export type BridgeLocalFolderView = {
  id: string;
  openedAt: number;
  cacheIdentity?: string;
  directory?: FileSystemDirectoryHandle;
  nestedJpgs: boolean;
  verifying: boolean;
  scrollTop: number;
  marks: CachedBridgeMarks;
  droppedFileCount?: number;
  diagnostics: BridgeLocalDiagnostics;
};
