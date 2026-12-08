import {
  bridgeFileKind,
  scanBridgeFolder,
  sortBridgeJpgs,
  type BridgeFolderScan,
  type BridgeFolderScanOptions,
  type BridgeJpgFile,
} from "@/lib/photo-bridge/bridgeFiles";
import { isDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";
import type { BridgeFolderTrailItem } from "@/lib/photo-bridge/recentFolder";
import { isCameraGeneratedFolderName } from "@/lib/photo-classifier/departmentResolver";
import { isJpgSourceGroupName } from "@/lib/photo-classifier/node/storageLayout";
import { isHiddenSystemFile } from "@/lib/photo/extensions";

type BridgeFolderScanner = (
  directory: FileSystemDirectoryHandle,
  folderPath: string,
  options: BridgeFolderScanOptions,
) => Promise<BridgeFolderScan>;

function isJpgIntegratedFolder(name: string): boolean {
  return name.normalize("NFC").trim().toLocaleUpperCase("en-US") === "JPG전체";
}

function isCameraJpgDirectory(name: string): boolean {
  return isCameraGeneratedFolderName(name) || isJpgSourceGroupName(name);
}

function safeFolderPrefix(path: string): string {
  return path
    .normalize("NFC")
    .replace(/[\\/:*?"<>|\s]+/gu, "_")
    .replace(/^_+|_+$/gu, "") || "CAMERA";
}

function uniqueCameraOutputNames(jpgs: readonly BridgeJpgFile[]): BridgeJpgFile[] {
  const counts = new Map<string, number>();
  for (const photo of jpgs) {
    const key = (photo.sourceName ?? photo.name).normalize("NFC").toLocaleLowerCase("en-US");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const reserved = new Set<string>();
  return jpgs.map((photo) => {
    const sourceName = photo.sourceName ?? photo.name;
    const key = sourceName.normalize("NFC").toLocaleLowerCase("en-US");
    let outputName = sourceName;
    if ((counts.get(key) ?? 0) > 1) {
      const prefix = safeFolderPrefix(photo.relativeDirectory);
      outputName = `${prefix}_${sourceName}`;
    }
    const extensionIndex = outputName.lastIndexOf(".");
    const stem = extensionIndex > 0 ? outputName.slice(0, extensionIndex) : outputName;
    const extension = extensionIndex > 0 ? outputName.slice(extensionIndex) : "";
    let uniqueName = outputName;
    let suffix = 2;
    while (reserved.has(uniqueName.normalize("NFC").toLocaleLowerCase("en-US"))) {
      uniqueName = `${stem}_${suffix}${extension}`;
      suffix += 1;
    }
    reserved.add(uniqueName.normalize("NFC").toLocaleLowerCase("en-US"));
    return { ...photo, classificationName: uniqueName, sourceName };
  });
}

async function inspectJpgRoot(directory: FileSystemDirectoryHandle, signal?: AbortSignal) {
  const cameraDirectories: FileSystemDirectoryHandle[] = [];
  let directJpgCount = 0;
  let meaningfulDirectoryCount = 0;
  for await (const [name, handle] of (directory as FileSystemDirectoryHandle & {
    entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  }).entries()) {
    signal?.throwIfAborted();
    if (isHiddenSystemFile(name) || isDeliveredRoundFolder(name)) continue;
    if (handle.kind === "file") {
      if (bridgeFileKind(name) === "jpg") directJpgCount += 1;
      continue;
    }
    if (isCameraJpgDirectory(name)) cameraDirectories.push(handle as FileSystemDirectoryHandle);
    else meaningfulDirectoryCount += 1;
  }
  cameraDirectories.sort((left, right) => left.name.localeCompare(right.name, "ko", { numeric: true, sensitivity: "base" }));
  return { cameraDirectories, directJpgCount, meaningfulDirectoryCount };
}

export async function scanBridgeCameraFolderScope({
  directory,
  trail,
  folderPath,
  scanFolder = scanBridgeFolder,
  options,
}: {
  directory: FileSystemDirectoryHandle;
  trail: readonly BridgeFolderTrailItem[];
  folderPath: string;
  scanFolder?: BridgeFolderScanner;
  options?: BridgeFolderScanOptions;
}): Promise<BridgeFolderScan | null> {
  const active = trail.at(-1);
  const parent = trail.at(-2);
  const activeIsCameraChild = Boolean(
    active
    && parent
    && isCameraJpgDirectory(active.name)
    && isJpgIntegratedFolder(parent.name),
  );
  const activeIsJpgRoot = Boolean(active && isJpgIntegratedFolder(active.name));
  if (!activeIsCameraChild && !activeIsJpgRoot) return null;

  const outputDirectory = activeIsCameraChild ? parent!.handle : directory;
  const outputFolderPath = trail
    .slice(0, activeIsCameraChild ? -1 : undefined)
    .map((item) => item.name)
    .join(" / ");
  const inspected = await inspectJpgRoot(outputDirectory, options?.signal);
  if (!inspected.cameraDirectories.length) return null;
  const includeDirectJpgs = activeIsJpgRoot && inspected.directJpgCount > 0
    && inspected.cameraDirectories.some((item) => isJpgSourceGroupName(item.name));
  if (activeIsJpgRoot && (inspected.meaningfulDirectoryCount > 0 || inspected.directJpgCount > 0 && !includeDirectJpgs)) return null;

  const scans = new Map<string, BridgeFolderScan>();
  const appendOrder = new Map<string, BridgeJpgFile>();
  const onBatch = options?.onBatch;
  let emittedCount = 0;
  let batchTimer: ReturnType<typeof setTimeout> | undefined;
  const snapshot = (jpgs: BridgeJpgFile[]): BridgeFolderScan => {
    const values = [...scans.entries()];
    const unreadableFolders = values.flatMap(([prefix, scan]) => (scan.unreadableFolders ?? []).map((location) => [prefix, location].filter(Boolean).join("/")));
    const unreadableFiles = values.flatMap(([prefix, scan]) => (scan.unreadableFiles ?? []).map((location) => prefix ? `${prefix}/${location}` : location));
    return {
      folders: inspected.cameraDirectories,
      jpgs,
      raws: [],
      sidecars: [],
      ignoredCount: values.reduce((sum, [, scan]) => sum + scan.ignoredCount, 0),
      nestedJpgCount: jpgs.length - (scans.get("")?.jpgs.length ?? 0),
      unreadableFolderCount: values.reduce((sum, [, scan]) => sum + scan.unreadableFolderCount, 0),
      unreadableFolders,
      unreadableFiles,
      folderImageCounts: Object.fromEntries(values.filter(([prefix]) => prefix).map(([prefix, scan]) => [
        prefix, scan.jpgs.length + scan.raws.length,
      ])),
      classificationScope: {
        outputDirectory,
        folderPath: trail.map((item) => item.name),
        sourceFolderNames: inspected.cameraDirectories.map((item) => item.name),
      },
    };
  };
  const emit = () => {
    clearTimeout(batchTimer);
    batchTimer = undefined;
    emittedCount = appendOrder.size;
    if (!options?.signal?.aborted) onBatch?.(snapshot([...appendOrder.values()]));
  };
  const scanJpgDirectory = async (sourceDirectory: FileSystemDirectoryHandle, prefix = sourceDirectory.name.normalize("NFC")) => {
    const update = (scan: BridgeFolderScan) => {
      if (options?.signal?.aborted) return;
      scans.set(prefix, scan);
      for (const photo of scan.jpgs) {
        if (appendOrder.has(photo.id)) continue;
        const relativeDirectory = [prefix, photo.relativeDirectory].filter(Boolean).join("/");
        const sourceName = photo.sourceName ?? photo.name;
        const relativePath = relativeDirectory ? `${relativeDirectory}/${sourceName}` : sourceName;
        appendOrder.set(photo.id, { ...photo, sourceName, relativeDirectory, relativePath });
      }
      if (!onBatch) return;
      if ((!emittedCount && appendOrder.size) || appendOrder.size - emittedCount >= 200) emit();
      else batchTimer ??= setTimeout(emit, 150);
    };
    try {
      update(await scanFolder(sourceDirectory, [outputFolderPath || folderPath, prefix].filter(Boolean).join("/"), {
        includeNestedJpgs: Boolean(prefix),
        maxDepth: 2,
        directoryConcurrency: 1,
        signal: options?.signal,
        trackSidecars: options?.trackSidecars,
        thumbnailFolderKey: options?.thumbnailFolderKey,
        onBatch: onBatch ? update : undefined,
      }));
    } catch (error) {
      if (options?.signal?.aborted) throw error;
      update({ folders: [], jpgs: [], raws: [], sidecars: [], ignoredCount: 0, nestedJpgCount: 0, unreadableFolderCount: 1, unreadableFolders: [""] });
    }
  };
  try {
    if (includeDirectJpgs) await scanJpgDirectory(outputDirectory, "");
    const current = activeIsCameraChild ? inspected.cameraDirectories.find((item) => item.name === directory.name) : undefined;
    if (current) {
      await scanJpgDirectory(current);
      if (onBatch) emit();
    }
    const remaining = inspected.cameraDirectories.filter((item) => item !== current);
    for (let index = 0; index < remaining.length; index += 6) {
      options?.signal?.throwIfAborted();
      await Promise.all(remaining.slice(index, index + 6).map((folder) => scanJpgDirectory(folder)));
    }
    options?.signal?.throwIfAborted();
    const ordered = sortBridgeJpgs([...appendOrder.values()], "filename");
    return snapshot(uniqueCameraOutputNames(ordered));
  } finally {
    clearTimeout(batchTimer);
  }
}
