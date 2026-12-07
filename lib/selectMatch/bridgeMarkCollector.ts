import type { BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import type { CachedBridgeMark, CachedBridgeMarks } from "@/lib/photo-bridge/recentFolder";
import { normalizePhotoToolFileKey } from "@/lib/photo-bridge/toolLinkage";
import {
  isFileSystemNotFoundError,
  findBridgeMarkSidecar,
  readBridgeMarkFromJpegHeader,
  readBridgeMarkFromXmpText,
  readBridgeMarkEmbedded,
  readBridgeMarkSidecar,
} from "@/lib/selectMatch/bridgeMarkReader";
import type {
  AdobeBridgeMark,
  AdobeBridgeMarksProgress,
  AdobeBridgeMarksResult,
  AdobeBridgeRatingCandidate,
} from "@/lib/selectMatch/bridgeMarkTypes";

async function resolveRatingDirectory(
  root: FileSystemDirectoryHandle,
  relativeDirectory: string | undefined,
): Promise<FileSystemDirectoryHandle> {
  let current = root;
  for (const segment of relativeDirectory?.split("/").filter(Boolean) ?? []) {
    let next: FileSystemDirectoryHandle | null = null;
    for (const candidate of [segment, segment.normalize("NFC"), segment.normalize("NFD")]) {
      try {
        next = await current.getDirectoryHandle(candidate);
        break;
      } catch (error) {
        if (!isFileSystemNotFoundError(error)) throw error;
      }
    }
    if (!next) {
      const iterable = current as FileSystemDirectoryHandle & {
        entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
      };
      for await (const [name, handle] of iterable.entries()) {
        if (handle.kind === "directory" && name.normalize("NFC") === segment.normalize("NFC")) {
          next = handle as FileSystemDirectoryHandle;
          break;
        }
      }
    }
    if (!next) throw new Error(`별점 폴더를 찾지 못했습니다: ${segment}`);
    current = next;
  }
  return current;
}

export async function collectAdobeBridgeMarks(
  directory: FileSystemDirectoryHandle,
  photos: readonly AdobeBridgeRatingCandidate[],
  options: {
    concurrency?: number;
    signal?: AbortSignal;
    onProgress?: (progress: AdobeBridgeMarksProgress) => void;
  } = {},
): Promise<AdobeBridgeMarksResult> {
  const marks = new Map<string, AdobeBridgeMark>();
  const directoryCache = new Map<string, Promise<FileSystemDirectoryHandle>>();
  let cursor = 0;
  let read = 0;
  let rated = 0;
  let colored = 0;
  let failed = 0;
  let firstError: string | null = null;
  const failedFileNames: string[] = [];
  const concurrency = Math.min(Math.max(1, options.concurrency ?? 12), Math.max(1, photos.length));
  const report = (force = false) => {
    if (force || (read + failed) % 25 === 0) {
      options.onProgress?.({ read, total: photos.length, rated, colored, failed });
    }
  };
  const directoryFor = (photo: AdobeBridgeRatingCandidate) => {
    if (photo.parentHandle) return Promise.resolve(photo.parentHandle);
    const key = photo.relativeDirectory?.normalize("NFC") ?? "";
    const cached = directoryCache.get(key);
    if (cached) return cached;
    const resolved = resolveRatingDirectory(directory, photo.relativeDirectory);
    directoryCache.set(key, resolved);
    return resolved;
  };
  const worker = async () => {
    while (!options.signal?.aborted) {
      const index = cursor++;
      if (index >= photos.length) return;
      const photo = photos[index];
      const basename = (photo.sourceName ?? photo.name).replace(/\.[^.]+$/, "");
      try {
        const ratingDirectory = await directoryFor(photo);
        const freshFile = photo.handle ? await photo.handle.getFile() : photo.file;
        const sidecar = await readBridgeMarkSidecar(ratingDirectory, basename);
        const embedded = freshFile
          ? await readBridgeMarkEmbedded(freshFile)
          : { rating: null, colorLabel: null };
        const mark = {
          rating: sidecar.rating ?? embedded.rating,
          colorLabel: sidecar.colorLabel ?? embedded.colorLabel,
        };
        if (mark.rating !== null || mark.colorLabel !== null) {
          marks.set(normalizePhotoToolFileKey(photo.name), mark);
        }
        if (mark.rating !== null) rated += 1;
        if (mark.colorLabel !== null) colored += 1;
        read += 1;
      } catch (error) {
        failed += 1;
        if (failedFileNames.length < 20) failedFileNames.push(photo.name);
        const message = error instanceof Error ? error.message : String(error);
        if (!firstError) {
          firstError = message;
          console.error(`[olivia-bridge] Adobe mark read failed for ${photo.name}`, error);
        }
      }
      report();
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  if (options.signal?.aborted) throw new DOMException("작업이 취소되었습니다.", "AbortError");
  report(true);
  return { marks, read, total: photos.length, rated, colored, failed, failedFileNames, firstError };
}

export async function collectAdobeBridgeRatings(
  directory: FileSystemDirectoryHandle,
  photos: readonly AdobeBridgeRatingCandidate[],
  options: { concurrency?: number; signal?: AbortSignal } = {},
): Promise<Map<string, number>> {
  const result = await collectAdobeBridgeMarks(directory, photos, options);
  return new Map(photos.flatMap((photo) => {
    const key = normalizePhotoToolFileKey(photo.name);
    const mark = result.marks.get(key);
    return mark?.rating === null || mark?.rating === undefined ? [] : [[key, mark.rating] as const];
  }));
}

export type BridgeLocalMarkPriority = {
  urgent: boolean;
  wake?: () => void;
};

type LocalMarkProgress = AdobeBridgeMarksProgress & {
  failedFileNames: string[];
  firstError: string | null;
};

function localMarkVersion(photo: Pick<BridgeJpgFile, "size" | "lastModified">, xmp?: File | null) {
  if (xmp === undefined) return null;
  return [photo.size, photo.lastModified, xmp?.size ?? "-", xmp?.lastModified ?? "-"].join(":");
}

async function waitForLocalMarkIdle(priority: BridgeLocalMarkPriority, signal: AbortSignal) {
  if (priority.urgent) return;
  await new Promise<void>((resolve) => {
    const idle = typeof window.requestIdleCallback === "function";
    const finish = () => {
      if (idle) window.cancelIdleCallback(id);
      else window.clearTimeout(id);
      signal.removeEventListener("abort", finish);
      priority.wake = undefined;
      resolve();
    };
    priority.wake = finish;
    signal.addEventListener("abort", finish, { once: true });
    const id = idle ? window.requestIdleCallback(finish, { timeout: 300 }) : window.setTimeout(finish, 24);
  });
}

export async function collectLocalBridgeMarks(
  photos: readonly BridgeJpgFile[],
  options: {
    cached: CachedBridgeMarks;
    refresh: boolean;
    signal: AbortSignal;
    priority: BridgeLocalMarkPriority;
    visibleIds: () => readonly string[];
    onProgress: (marks: CachedBridgeMarks, progress: LocalMarkProgress) => void;
  },
) {
  const marks: CachedBridgeMarks = {};
  const pending = new Map<string, BridgeJpgFile>();
  const status: LocalMarkProgress = {
    total: photos.length, read: 0, rated: 0, colored: 0, failed: 0, failedFileNames: [], firstError: null,
  };
  const remember = (id: string, entry: CachedBridgeMark) => {
    marks[id] = entry;
    status.read += 1;
    if (entry.mark.rating !== null) status.rated += 1;
    if (entry.mark.colorLabel !== null) status.colored += 1;
  };

  for (const photo of photos) {
    const previous = options.cached[photo.id];
    const version = localMarkVersion(photo, photo.xmpFile);
    if (!options.refresh && version && previous?.version === version) remember(photo.id, previous);
    else pending.set(photo.id, photo);
  }

  const report = () => options.onProgress(marks, { ...status, failedFileNames: [...status.failedFileNames] });
  report();
  let lastReport = performance.now();
  while (pending.size) {
    options.signal.throwIfAborted();
    const visible = options.visibleIds().flatMap((id) => pending.get(id) ?? []);
    if (!visible.length) await waitForLocalMarkIdle(options.priority, options.signal);
    options.signal.throwIfAborted();
    const batch = visible.length ? visible.slice(0, 8) : Array.from(pending.values()).slice(0, 8);
    await Promise.all(batch.map(async (photo) => {
      pending.delete(photo.id);
      try {
        const original = options.refresh && photo.handle ? await photo.handle.getFile() : photo.file;
        const metadata = original ?? photo;
        const xmp = options.refresh && photo.parentHandle
          ? await findBridgeMarkSidecar(photo.parentHandle, (photo.sourceName ?? photo.name).replace(/\.[^.]+$/u, ""))
          : photo.xmpHandle ? await photo.xmpHandle.getFile()
            : photo.xmpFile === undefined && photo.parentHandle
              ? await findBridgeMarkSidecar(photo.parentHandle, (photo.sourceName ?? photo.name).replace(/\.[^.]+$/u, ""))
              : photo.xmpFile ?? null;
        const version = localMarkVersion(metadata, xmp)!;
        const cached = options.cached[photo.id];
        if (cached?.version === version) {
          remember(photo.id, cached);
          return;
        }
        const sidecar = xmp ? readBridgeMarkFromXmpText(await xmp.text()) : { rating: null, colorLabel: null };
        const file = original ?? await photo.handle?.getFile();
        let embedded = sidecar;
        if (file && (sidecar.rating === null || sidecar.colorLabel === null)) {
          embedded = /^(?:jpe?g)$/iu.test(photo.extension)
            ? await readBridgeMarkFromJpegHeader(file)
            : await readBridgeMarkEmbedded(file);
        }
        remember(photo.id, {
          version,
          mark: { rating: sidecar.rating ?? embedded.rating, colorLabel: sidecar.colorLabel ?? embedded.colorLabel },
        });
      } catch (error) {
        status.failed += 1;
        if (status.failedFileNames.length < 20) status.failedFileNames.push(photo.relativePath || photo.name);
        status.firstError ??= error instanceof Error ? error.message : String(error);
      }
    }));
    options.signal.throwIfAborted();
    if (visible.length || !pending.size || performance.now() - lastReport >= 150) {
      report();
      lastReport = performance.now();
    }
  }
  return { marks, status };
}
