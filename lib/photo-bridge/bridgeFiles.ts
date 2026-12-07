import { CAMERA_JPG_EXTENSIONS, RAW_PHOTO_EXTENSIONS, isHiddenSystemFile } from "@/lib/photo/extensions";
import { buildVisualBoundaryCandidates, sortTimestampedFiles } from "@/lib/photo-classifier/candidate-builder";
import { decideBoundary } from "@/lib/photo-classifier/boundary-score";
import { stabilizeBoundaries } from "@/lib/photo-classifier/boundary-stabilizer";
import { getClassificationSettings } from "@/lib/photo-classifier/classification-settings";
import { extractFeaturesWithWorkers } from "@/lib/photo-classifier/feature-worker-client";
import type { LocalVisualFeatures, SceneBoundaryDecision, TimestampSource } from "@/lib/photo-classifier/hybrid-types";
import { featureCacheKey, getCachedFeatures, setCachedFeatures } from "@/lib/photo-classifier/scene-cache";
import { buildSceneRangesFromBoundaries } from "@/lib/photo-classifier/scene-builder";
import { readPhotoTimestamp } from "@/lib/photo-classifier/timestamp";
import { isDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";

const BRIDGE_SIDECAR_EXTENSIONS = new Set(["xmp"]);

export type BridgeFileKind = "jpg" | "raw" | "sidecar" | "other";

export type BridgeJpgFile = {
  id: string;
  name: string;
  /** 카메라 하위 폴더 통합 시 실제 원본 파일명. */
  sourceName?: string;
  /** 사진 분류 출력에서만 사용하는 충돌 없는 파일명. 다른 Bridge 도구에는 영향을 주지 않는다. */
  classificationName?: string;
  relativeDirectory: string;
  relativePath: string;
  extension: string;
  handle?: FileSystemFileHandle;
  parentHandle?: FileSystemDirectoryHandle;
  file?: File;
  thumbnailUrl?: string;
  /** Stable identity of the local folder whose thumbnails can be reused. */
  thumbnailFolderKey?: string;
  /** null means the directory was checked and has no matching XMP. */
  xmpFile?: File | null;
  xmpHandle?: FileSystemFileHandle | null;
  size: number;
  lastModified: number;
  captureTimestamp?: number;
  timestampSource?: TimestampSource;
};

export type BridgeJpgSortMode = "filename" | "capture";

export type BridgeRawFile = Omit<BridgeJpgFile, "file">;

export type BridgeSidecarFile = BridgeRawFile;

export type BridgeFolderScan = {
  folders: FileSystemDirectoryHandle[];
  jpgs: BridgeJpgFile[];
  raws: BridgeRawFile[];
  sidecars: BridgeSidecarFile[];
  ignoredCount: number;
  nestedJpgCount: number;
  unreadableFolderCount: number;
  unreadableFolders?: string[];
  unreadableFiles?: string[];
  folderImageCounts?: Record<string, number>;
  classificationScope?: {
    outputDirectory: FileSystemDirectoryHandle;
    folderPath: string[];
    sourceFolderNames: string[];
  };
};

export type BridgeFolderScanOptions = {
  includeNestedJpgs?: boolean;
  maxDepth?: number;
  directoryConcurrency?: number;
  signal?: AbortSignal;
  onBatch?: (scan: BridgeFolderScan) => void;
  thumbnailFolderKey?: string;
  trackSidecars?: boolean;
  deferSidecarReads?: boolean;
};

export type BridgeScene = {
  id: string;
  label: string;
  startIndex: number;
  endIndex: number;
  fileCount: number;
  firstFileName: string;
  lastFileName: string;
  representativeFileName: string;
  needsReview: boolean;
};

export type BridgeAnalyzedJpgFile = BridgeJpgFile & {
  mtime: number;
  timestampSource: TimestampSource;
  visualFeatures: LocalVisualFeatures;
};

export type BridgeSceneAnalysis = {
  files: BridgeAnalyzedJpgFile[];
  boundaries: SceneBoundaryDecision[];
  scenes: BridgeScene[];
};

function extensionOf(name: string) {
  return name.split(".").pop()?.toLocaleLowerCase("en-US") ?? "";
}

export function bridgeFileKind(name: string): BridgeFileKind {
  if (isHiddenSystemFile(name)) return "other";
  const extension = extensionOf(name);
  if (CAMERA_JPG_EXTENSIONS.has(extension)) return "jpg";
  if (RAW_PHOTO_EXTENSIONS.has(extension)) return "raw";
  if (BRIDGE_SIDECAR_EXTENSIONS.has(extension)) return "sidecar";
  return "other";
}

export function partitionBridgeFileNames(names: readonly string[]) {
  const jpg: string[] = [];
  const raw: string[] = [];
  const sidecar: string[] = [];
  const other: string[] = [];
  for (const name of names) {
    const kind = bridgeFileKind(name);
    (kind === "jpg" ? jpg : kind === "raw" ? raw : kind === "sidecar" ? sidecar : other).push(name);
  }
  return { jpg, raw, sidecar, other };
}

const fileCollator = new Intl.Collator("ko", { numeric: true, sensitivity: "base" });
const naturalSort = (left: { name: string }, right: { name: string }) => fileCollator.compare(left.name, right.name);

const bridgeFileSort = (left: Pick<BridgeJpgFile, "relativePath">, right: Pick<BridgeJpgFile, "relativePath">) => (
  fileCollator.compare(left.relativePath, right.relativePath)
);

export function sortBridgeJpgs(files: readonly BridgeJpgFile[], mode: BridgeJpgSortMode) {
  return [...files].sort((left, right) => {
    if (mode === "capture") {
      const timeDelta = (left.captureTimestamp ?? left.lastModified) - (right.captureTimestamp ?? right.lastModified);
      if (timeDelta !== 0) return timeDelta;
    }
    return bridgeFileSort(left, right);
  });
}

export async function readBridgeCaptureMetadata(
  jpgs: readonly BridgeJpgFile[],
  options: {
    signal?: AbortSignal;
    concurrency?: number;
    onProgress?: (completed: number, total: number) => void;
  } = {},
) {
  const output = new Array<BridgeJpgFile>(jpgs.length);
  let cursor = 0;
  let completed = 0;
  const concurrency = Math.min(8, Math.max(1, Math.trunc(options.concurrency ?? 6)), Math.max(1, jpgs.length));
  const workers = Array.from({ length: concurrency }, async () => {
    while (!options.signal?.aborted) {
      const index = cursor++;
      if (index >= jpgs.length) return;
      const entry = jpgs[index];
      if (entry.captureTimestamp !== undefined && entry.timestampSource) {
        output[index] = entry;
      } else {
        const timestamp = entry.file ? await readPhotoTimestamp(entry.file) : null;
        output[index] = {
          ...entry,
          captureTimestamp: timestamp?.timestamp ?? entry.lastModified,
          timestampSource: timestamp?.source ?? "mtime",
        };
      }
      completed += 1;
      options.onProgress?.(completed, jpgs.length);
    }
  });
  await Promise.all(workers);
  if (options.signal?.aborted) throw new DOMException("작업이 취소되었습니다.", "AbortError");
  return output;
}

export async function readBridgePhotoFile(photo: BridgeJpgFile): Promise<File> {
  if (photo.file) return photo.file;
  if (photo.handle) return photo.handle.getFile();
  throw new Error(`${photo.name} 원본 파일을 읽을 수 없습니다.`);
}

type BridgeFileEntry = {
  name: string;
  kind: Exclude<BridgeFileKind, "other">;
  handle: FileSystemFileHandle;
};

export function bridgeLocalPhotoId(folderPath: string, relativePath: string, size: number, lastModified: number) {
  return `${folderPath.normalize("NFC")}:${relativePath}:${size}:${lastModified}`;
}

function localBridgeFile(
  entry: BridgeFileEntry,
  file: File,
  folderKey: string,
  relativeDirectory: string,
  parentHandle?: FileSystemDirectoryHandle,
  thumbnailFolderKey?: string,
): BridgeJpgFile {
  const name = entry.name.normalize("NFC");
  const relativePath = relativeDirectory ? `${relativeDirectory}/${name}` : name;
  return {
    id: bridgeLocalPhotoId(folderKey, relativePath, file.size, file.lastModified),
    name,
    relativeDirectory,
    relativePath,
    extension: extensionOf(name).toLocaleUpperCase("en-US"),
    size: file.size,
    lastModified: file.lastModified,
    handle: entry.handle,
    parentHandle,
    thumbnailFolderKey,
    ...(entry.kind === "jpg" ? { file } : {}),
  };
}

function xmpKey(name: string) {
  return name.replace(/\.[^.]+$/u, "").normalize("NFC").toLocaleLowerCase("en-US");
}

type LocalDirectory = {
  handle: FileSystemDirectoryHandle;
  relativeDirectory: string;
  depth: number;
};

export async function scanBridgeFolder(
  directory: FileSystemDirectoryHandle,
  folderKey = directory.name,
  options: BridgeFolderScanOptions = {},
): Promise<BridgeFolderScan> {
  const maxDepth = Math.min(10, Math.max(1, Math.trunc(options.maxDepth ?? 5)));
  const directoryConcurrency = Math.min(6, Math.max(1, options.directoryConcurrency ?? 6));
  const folders: FileSystemDirectoryHandle[] = [];
  const jpgs: BridgeJpgFile[] = [];
  const raws: BridgeRawFile[] = [];
  const sidecars: BridgeSidecarFile[] = [];
  const directories: LocalDirectory[] = [];
  const unreadableFolders: string[] = [];
  const unreadableFiles: string[] = [];
  const folderImageCounts: Record<string, number> = Object.create(null);
  let ignoredCount = 0;
  let nestedJpgCount = 0;
  let batchCount = 0;
  let batchTimer: ReturnType<typeof setTimeout> | undefined;

  const snapshot = (): BridgeFolderScan => ({
    folders: [...folders],
    jpgs: [...jpgs],
    raws: [...raws],
    sidecars: [...sidecars],
    ignoredCount,
    nestedJpgCount,
    unreadableFolderCount: unreadableFolders.length,
    ...(unreadableFolders.length ? { unreadableFolders: [...unreadableFolders] } : {}),
    ...(unreadableFiles.length ? { unreadableFiles: [...unreadableFiles] } : {}),
    ...(options.includeNestedJpgs ? { folderImageCounts: { ...folderImageCounts } } : {}),
  });
  const emitBatch = () => {
    clearTimeout(batchTimer);
    batchTimer = undefined;
    batchCount = 0;
    if (!options.signal?.aborted) options.onBatch?.(snapshot());
  };
  const queueBatch = () => {
    if (!options.onBatch) return;
    batchCount += 1;
    if (batchCount >= 200) emitBatch();
    else batchTimer ??= setTimeout(emitBatch, 150);
  };

  const visit = async ({ handle, relativeDirectory, depth }: LocalDirectory) => {
    const entries: BridgeFileEntry[] = [];
    const localSidecars = new Map<string, FileSystemFileHandle>();
    const xmpReads = new Map<FileSystemFileHandle, Promise<File | undefined>>();
    const topFolder = relativeDirectory.split("/", 1)[0];
    const iterable = handle as FileSystemDirectoryHandle & {
      entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
    };
    try {
      for await (const [name, item] of iterable.entries()) {
        options.signal?.throwIfAborted();
        if (isHiddenSystemFile(name)) {
          ignoredCount += 1;
          continue;
        }
        if (item.kind === "directory") {
          const subfolder = item as FileSystemDirectoryHandle;
          if (depth === 0) {
            folders.push(subfolder);
            folderImageCounts[name.normalize("NFC")] = 0;
          }
          if (options.includeNestedJpgs && depth < maxDepth && !isDeliveredRoundFolder(name)) {
            directories.push({
              handle: subfolder,
              relativeDirectory: [relativeDirectory, name.normalize("NFC")].filter(Boolean).join("/"),
              depth: depth + 1,
            });
          }
          continue;
        }
        const kind = bridgeFileKind(name);
        if (kind === "other") {
          ignoredCount += 1;
          continue;
        }
        if (topFolder && (kind === "jpg" || kind === "raw")) {
          folderImageCounts[topFolder] = (folderImageCounts[topFolder] ?? 0) + 1;
        }
        const fileHandle = item as FileSystemFileHandle;
        if (kind === "sidecar" && options.trackSidecars) localSidecars.set(xmpKey(name), fileHandle);
        if (!depth || kind === "jpg") entries.push({ name, kind, handle: fileHandle });
      }
    } catch (error) {
      if (!depth || options.signal?.aborted) throw error;
      unreadableFolders.push(relativeDirectory);
      queueBatch();
    }

    for (let index = 0; index < entries.length; index += 8) {
      options.signal?.throwIfAborted();
      await Promise.all(entries.slice(index, index + 8).map(async (entry) => {
        try {
          const file = await entry.handle.getFile();
          const photo = localBridgeFile(entry, file, folderKey, relativeDirectory, handle, options.thumbnailFolderKey);
          if (options.trackSidecars && entry.kind !== "sidecar") {
            const xmpHandle = localSidecars.get(xmpKey(entry.name));
            if (!xmpHandle) photo.xmpFile = null;
            else if (options.deferSidecarReads) photo.xmpHandle = xmpHandle;
            else {
              const xmpRead = xmpReads.get(xmpHandle) ?? xmpHandle.getFile().catch(() => undefined);
              xmpReads.set(xmpHandle, xmpRead);
              photo.xmpFile = await xmpRead;
            }
          }
          if (options.signal?.aborted) return;
          if (entry.kind === "jpg") {
            jpgs.push(photo);
            if (depth) nestedJpgCount += 1;
          } else if (entry.kind === "raw") raws.push(photo);
          else sidecars.push(photo);
          queueBatch();
        } catch {
          if (options.signal?.aborted) return;
          unreadableFiles.push([relativeDirectory, entry.name].filter(Boolean).join("/"));
          queueBatch();
        }
      }));
    }
  };
  try {
    await visit({ handle: directory, relativeDirectory: "", depth: 0 });
    options.signal?.throwIfAborted();
    emitBatch();
    let index = 0;
    while (index < directories.length) {
      options.signal?.throwIfAborted();
      const batch = directories.slice(index, index + directoryConcurrency);
      index += batch.length;
      await Promise.all(batch.map(visit));
    }
    options.signal?.throwIfAborted();
    folders.sort(naturalSort);
    jpgs.sort(bridgeFileSort);
    raws.sort(naturalSort);
    sidecars.sort(naturalSort);
    return snapshot();
  } finally {
    clearTimeout(batchTimer);
  }
}

export async function scanDroppedBridgeFiles(
  handles: readonly FileSystemFileHandle[],
  folderKey: string,
  signal: AbortSignal,
): Promise<BridgeFolderScan> {
  const result: BridgeFolderScan = {
    folders: [], jpgs: [], raws: [], sidecars: [], ignoredCount: 0, nestedJpgCount: 0, unreadableFolderCount: 0,
  };
  const seen = new Set<string>();
  for (const handle of handles) {
    signal.throwIfAborted();
    const kind = bridgeFileKind(handle.name);
    if (kind === "other") {
      result.ignoredCount += 1;
      continue;
    }
    try {
      const file = await handle.getFile();
      const photo = localBridgeFile({ name: handle.name, handle, kind }, file, folderKey, "");
      // Files from different folders can share a name and metadata in an untethered drop.
      if (seen.has(photo.id)) photo.id += `:${seen.size}`;
      seen.add(photo.id);
      if (kind === "jpg") result.jpgs.push(photo);
      else if (kind === "raw") result.raws.push(photo);
      else result.sidecars.push(photo);
    } catch {
      (result.unreadableFiles ??= []).push(handle.name);
    }
  }
  signal.throwIfAborted();
  return result;
}

export function updateBridgeSelection(input: {
  current: ReadonlySet<string>;
  orderedIds: readonly string[];
  clickedId: string;
  anchorId: string | null;
  additive: boolean;
  range: boolean;
}) {
  const next = new Set(input.current);
  if (input.range && input.anchorId) {
    const anchorIndex = input.orderedIds.indexOf(input.anchorId);
    const clickedIndex = input.orderedIds.indexOf(input.clickedId);
    if (anchorIndex >= 0 && clickedIndex >= 0) {
      if (!input.additive) next.clear();
      const [start, end] = anchorIndex < clickedIndex ? [anchorIndex, clickedIndex] : [clickedIndex, anchorIndex];
      for (let index = start; index <= end; index += 1) next.add(input.orderedIds[index]);
      return next;
    }
  }
  if (input.additive) {
    if (next.has(input.clickedId)) next.delete(input.clickedId);
    else next.add(input.clickedId);
  } else {
    next.clear();
    next.add(input.clickedId);
  }
  return next;
}

/** 명시 선택이 없으면 현재 화면에 보이는 JPG 전체를 도구 입력으로 사용한다. */
export function resolveBridgeToolSelection(current: ReadonlySet<string>, visibleIds: readonly string[]) {
  return current.size ? new Set(current) : new Set(visibleIds);
}

type TimestampedBridgeFile = BridgeJpgFile & {
  mtime: number;
  timestampSource: TimestampSource;
};

async function timestampBridgeFiles(
  jpgs: readonly BridgeJpgFile[],
  signal: AbortSignal | undefined,
  onProgress: ((completed: number, total: number, stage: string) => void) | undefined,
) {
  const metadata = await readBridgeCaptureMetadata(jpgs, {
    signal,
    concurrency: 4,
    onProgress: (completed, total) => onProgress?.(completed, total, "촬영시간 읽는 중"),
  });
  return sortTimestampedFiles(metadata.map((entry): TimestampedBridgeFile => ({
    ...entry,
    name: entry.classificationName ?? entry.name,
    sourceName: entry.sourceName ?? entry.name,
    mtime: entry.captureTimestamp ?? entry.lastModified,
    timestampSource: entry.timestampSource ?? "mtime",
  })));
}

export async function analyzeBridgeScenes(input: {
  folderKey: string;
  jpgs: readonly BridgeJpgFile[];
  signal?: AbortSignal;
  onProgress?: (completed: number, total: number, stage: string) => void;
}): Promise<BridgeSceneAnalysis> {
  if (input.jpgs.length === 0) return { files: [], boundaries: [], scenes: [] };
  const files = await timestampBridgeFiles(input.jpgs, input.signal, input.onProgress);
  const settings = getClassificationSettings("default", "precise");
  const cacheKeys = files.map((entry) => entry.file
    ? featureCacheKey(input.folderKey, entry.file)
    : `${input.folderKey}:${entry.relativePath}:${entry.size}:${entry.lastModified}`);
  const cached = await getCachedFeatures(cacheKeys);
  const missingIndices = cached.flatMap((feature, index) => feature ? [] : [index]);
  const extracted = missingIndices.length ? await extractFeaturesWithWorkers({
    files: await Promise.all(missingIndices.map(async (index) => {
      const entry = files[index];
      if (entry.file) return entry.file;
      if (!entry.thumbnailUrl) throw new Error(`${entry.name} 썸네일 주소가 없습니다.`);
      const response = await fetch(entry.thumbnailUrl);
      if (!response.ok) throw new Error(`${entry.name} 썸네일을 읽지 못했습니다.`);
      const blob = await response.blob();
      return new File([blob], entry.name, {
        type: blob.type || "image/jpeg",
        lastModified: entry.lastModified,
      });
    })),
    concurrency: settings.maxConcurrentJobs,
    signal: input.signal,
    onProgress: (completed, total) => input.onProgress?.(completed, total, "화면 특징 분석 중"),
  }) : [];
  const features = [...cached] as Array<LocalVisualFeatures | null>;
  const cacheEntries: Array<{ key: string; features: LocalVisualFeatures }> = [];
  extracted.forEach((result, offset) => {
    const index = missingIndices[offset];
    features[index] = result.features;
    if (result.features) cacheEntries.push({ key: cacheKeys[index], features: result.features });
  });
  await setCachedFeatures(cacheEntries);
  if (input.signal?.aborted) throw new DOMException("작업이 취소되었습니다.", "AbortError");
  const blank: LocalVisualFeatures = {
    dHash: "0".repeat(64),
    colorHistogram: new Array(64).fill(0),
    backgroundGrid: new Array(24).fill(0),
    compositionGrid: new Array(16).fill(0),
    brightness: 0,
  };
  const firstValid = features.find((feature): feature is LocalVisualFeatures => Boolean(feature)) ?? blank;
  const safeFeatures = features.map((feature, index) => feature ?? features[index - 1] ?? firstValid);
  const analyzedFiles = files.map((file, index) => ({ ...file, visualFeatures: safeFeatures[index] }));
  input.onProgress?.(files.length, files.length, "Scene 계획 만드는 중");
  return rebuildBridgeSceneAnalysis(analyzedFiles);
}

export function rebuildBridgeSceneAnalysis(
  files: readonly BridgeAnalyzedJpgFile[],
): BridgeSceneAnalysis {
  if (files.length === 0) return { files: [], boundaries: [], scenes: [] };
  const settings = getClassificationSettings("default", "precise");
  const safeFeatures = files.map((file) => file.visualFeatures);
  const candidates = buildVisualBoundaryCandidates([...files], safeFeatures, settings);
  const decisions: SceneBoundaryDecision[] = candidates.map((candidate) => decideBoundary({
    candidate,
    analysis: null,
    settings,
    beforeFileName: files[candidate.boundaryIndex - 1].name,
    afterFileName: files[candidate.boundaryIndex].name,
    aiFailed: candidate.requiresAi,
  }));
  const stabilized = stabilizeBoundaries(decisions, files.length, settings.minimumSceneImages);
  const scenes = buildSceneRangesFromBoundaries(files.length, stabilized).map((range) => {
    const representativeIndex = Math.min(range.endIndex - 1, range.startIndex + Math.floor((range.endIndex - range.startIndex) / 2));
    return {
      id: `scene-${range.index}`,
      label: `Scene ${range.index}`,
      startIndex: range.startIndex,
      endIndex: range.endIndex,
      fileCount: range.endIndex - range.startIndex,
      firstFileName: files[range.startIndex].name,
      lastFileName: files[range.endIndex - 1].name,
      representativeFileName: files[representativeIndex].name,
      needsReview: Boolean(range.boundaryBefore?.needsReview),
    };
  });
  return {
    files: [...files],
    boundaries: stabilized,
    scenes,
  };
}
