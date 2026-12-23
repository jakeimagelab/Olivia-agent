import { copyFileHandle, renameDirHandle, type SplitRawFile } from "./browserFileOps";
import { resolveDroppedRawSearchFolder } from "@/lib/photo-bridge/browserRawSearchFolder";
import { loadRemoteWorkerStatus } from "@/lib/remote-jobs/workerStatusClient";
import { runRemoteRawMatchCopy } from "@/lib/selectMatch/remoteRawMatch";
import { loadThumb } from "./browserProcessing";
import { clearClassificationCheckpoint } from "./scene-cache";
import { isCameraGeneratedFolderName } from "./departmentResolver";
import type { AccuracyReport, SceneBoundaryDecision, SceneCorrection } from "./hybrid-types";
import type { FieldScene, SceneFile } from "./types";
import { makeCSV } from "./workspaceFormatting";

export type FieldFileOperation = {
  type: "copy_remove";
  category: "RAW" | "JPG";
  source: string;
  destination: string;
  status: "completed" | "failed";
  error?: string;
  at: string;
};

type FieldOutputProgress = {
  completed: number;
  total: number;
  message: string;
};

export function sanitizeFieldSceneFolderName(name: string, sceneIndex: number): string {
  const sanitized = name
    .replace(/[\\/:*?"<>|]/gu, "_")
    .replace(/[. ]+$/gu, "");
  return sanitized || `Scene_${String(sceneIndex + 1).padStart(2, "0")}`;
}

type DirectoryWithEntries = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
};

function cameraSourceFolderNames(
  rootDirectory: FileSystemDirectoryHandle,
  scenes: readonly FieldScene[],
): string[] {
  const rootName = rootDirectory.name.normalize("NFC");
  const names = new Set<string>();
  for (const scene of scenes) {
    for (const entry of scene.files) {
      if (!entry.sourceDirectory || entry.sourceDirectory === rootDirectory) continue;
      const topLevelName = String(entry.relativePath ?? "")
        .split(/[\\/]/u)
        .map((segment) => segment.normalize("NFC").trim())
        .find(Boolean);
      const candidate = topLevelName || entry.sourceDirectory.name.normalize("NFC").trim();
      if (!candidate || candidate === rootName || !isCameraGeneratedFolderName(candidate)) continue;
      names.add(candidate);
    }
  }
  return [...names];
}

async function pruneEmptyDirectoryTree({
  parent,
  directoryName,
  relativePath,
  removed,
  onSuppressedError,
}: {
  parent: FileSystemDirectoryHandle;
  directoryName: string;
  relativePath: string;
  removed: string[];
  onSuppressedError: (error: unknown) => void;
}): Promise<boolean> {
  let directory: FileSystemDirectoryHandle;
  try {
    directory = await parent.getDirectoryHandle(directoryName);
  } catch (error) {
    onSuppressedError(error);
    return false;
  }

  try {
    const childDirectories: string[] = [];
    for await (const [childName, handle] of (directory as DirectoryWithEntries).entries()) {
      if (handle.kind === "directory") childDirectories.push(childName);
    }
    for (const childName of childDirectories) {
      await pruneEmptyDirectoryTree({
        parent: directory,
        directoryName: childName,
        relativePath: `${relativePath}/${childName}`,
        removed,
        onSuppressedError,
      });
    }

    // 파일 이동 실패나 XMP·숨김 파일이 하나라도 남아 있으면 상위 폴더를 보존한다.
    for await (const _entry of (directory as DirectoryWithEntries).entries()) return false;
    await parent.removeEntry(directoryName);
    removed.push(relativePath);
    return true;
  } catch (error) {
    onSuppressedError(error);
    return false;
  }
}

async function writeReport(
  reportDirectory: FileSystemDirectoryHandle,
  name: string,
  content: string,
): Promise<void> {
  const handle = await reportDirectory.getFileHandle(name, { create: true });
  const writer = await handle.createWritable();
  await writer.write(`﻿${content}`);
  await writer.close();
}

async function moveRawFilesOnWorker(root: FileSystemDirectoryHandle, raws: readonly SplitRawFile[], isCancelled: () => boolean, onProgress?: (progress: FieldOutputProgress) => void) {
  const status = await loadRemoteWorkerStatus<{ workers?: Array<{ online: boolean | null }> }>("all=1");
  if (status.workers?.[0]?.online !== true) throw new Error("Mac Studio Worker를 연결해 RAW를 이동해 주세요.");
  const signal = new AbortController().signal;
  const directory = await resolveDroppedRawSearchFolder(root, ["nas"], signal);
  const items = await Promise.all(raws.map(async (raw) => {
    const file = await raw.handle.getFile();
    return { rawPath: raw.name, destDir: "RAW", rawAction: "move" as const, rawExpectedSize: file.size, rawExpectedCaptureTimeMs: null, rawExpectedLastModifiedMs: file.lastModified };
  }));
  if (isCancelled()) throw new Error("RAW 이동 취소");
  let cancelRequested = false;
  const result = await runRemoteRawMatchCopy({ rawRootPath: directory.path, items, logRows: [] }, {
    workerOnline: true,
    onJob: (job) => {
      if (job.progress) onProgress?.({ completed: job.progress.current, total: job.progress.total, message: job.progress.message });
      if (isCancelled() && !cancelRequested && (job.status === "RUNNING" || job.status === "QUEUED")) {
        cancelRequested = true;
        void fetch(`/api/remote-jobs?id=${encodeURIComponent(job.id)}`, { method: "DELETE" }).catch(() => { cancelRequested = false; });
      }
    },
  });
  return new Map(result.failures.map(({ path, error }) => [path, error]));
}

export async function executePlannedFieldOutput({
  rootDirectory,
  scenes,
  rawFiles,
  boundaryDecisions,
  sceneCorrections,
  accuracyReport,
  checkpointId,
  isCancelled,
  onProgress,
  copyFile = copyFileHandle,
  moveRawFiles = moveRawFilesOnWorker,
  thumbnailLoader = loadThumb,
  clearCheckpoint = clearClassificationCheckpoint,
  now = () => new Date().toISOString(),
  onSuppressedError = (error) => console.error("[OLIVIA] Suppressed error", error),
}: {
  rootDirectory: FileSystemDirectoryHandle;
  scenes: readonly FieldScene[];
  rawFiles: readonly SplitRawFile[];
  boundaryDecisions: readonly SceneBoundaryDecision[];
  sceneCorrections: readonly SceneCorrection[];
  accuracyReport: AccuracyReport | null;
  checkpointId: string;
  isCancelled: () => boolean;
  onProgress?: (progress: FieldOutputProgress) => void;
  copyFile?: typeof copyFileHandle;
  moveRawFiles?: typeof moveRawFilesOnWorker;
  thumbnailLoader?: (file: File, size?: number) => Promise<string | null>;
  clearCheckpoint?: (id: string) => Promise<void>;
  now?: () => string;
  onSuppressedError?: (error: unknown) => void;
}): Promise<{
  scenes: FieldScene[];
  jpgBaseDirectory: FileSystemDirectoryHandle;
  totalFiles: number;
  operations: FieldFileOperation[];
  removedSourceFolders: string[];
}> {
  const totalFiles = scenes.reduce((sum, scene) => sum + scene.fileCount, 0);
  const directSceneOutput = scenes.some((scene) => scene.files.some((entry) => (
    Boolean(entry.sourceDirectory) && entry.sourceDirectory !== rootDirectory
  )));
  const operations: FieldFileOperation[] = [];
  const sourceFolderNames = directSceneOutput ? cameraSourceFolderNames(rootDirectory, scenes) : [];
  const removedSourceFolders: string[] = [];
  let completed = 0;
  let lastUpdate = Date.now();
  let reportDirectory: FileSystemDirectoryHandle | null = null;
  try {
    reportDirectory = await rootDirectory.getDirectoryHandle("REPORT", { create: true });
  } catch (error) {
    onSuppressedError(error);
  }
  let journalWriteChain = Promise.resolve();
  const flushJournal = () => {
    if (!reportDirectory) return journalWriteChain;
    const snapshot = JSON.stringify({
      version: 1,
      root: rootDirectory.name,
      operations,
      updatedAt: now(),
    }, null, 2);
    journalWriteChain = journalWriteChain
      .then(() => writeReport(reportDirectory, "file_operation_journal.json", snapshot))
      .catch(onSuppressedError);
    return journalWriteChain;
  };

  if (rawFiles.length && !isCancelled()) {
    let failures: Map<string, string>;
    try {
      failures = await moveRawFiles(rootDirectory, rawFiles, isCancelled, onProgress);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures = new Map(rawFiles.map(({ name }) => [name, message]));
    }
    for (const raw of rawFiles) {
      const error = failures.get(raw.name);
      operations.push({ type: "copy_remove", category: "RAW", source: raw.name, destination: `RAW/${raw.name}`,
        status: error ? "failed" : "completed", ...(error ? { error } : {}), at: now() });
    }
    await flushJournal();
  }

  const jpgBaseDirectory = directSceneOutput
    ? rootDirectory
    : await rootDirectory.getDirectoryHandle("JPG", { create: true });
  if (!directSceneOutput) {
    try {
      const selectDirectory = await rootDirectory.getDirectoryHandle("SELECT", { create: true });
      await selectDirectory.getDirectoryHandle("JPG_SELECT", { create: true });
    } catch (error) {
      onSuppressedError(error);
    }
  }

  const updated = scenes.map((scene) => ({ ...scene }));
  for (let sceneIndex = 0; sceneIndex < updated.length; sceneIndex += 1) {
    if (isCancelled()) break;
    const scene = updated[sceneIndex];
    const targetName = sanitizeFieldSceneFolderName(scene.editedName, sceneIndex);
    let sceneDirectory: FileSystemDirectoryHandle;
    try {
      sceneDirectory = await jpgBaseDirectory.getDirectoryHandle(targetName, { create: true });
    } catch (error) {
      const message = `씬 폴더 생성 실패: ${error instanceof Error ? error.message : String(error)}`;
      for (const entry of scene.files) {
        operations.push({
          type: "copy_remove",
          category: "JPG",
          source: entry.relativePath ?? entry.sourceName ?? entry.name,
          destination: `${directSceneOutput ? "" : "JPG/"}${targetName}/${entry.name}`,
          status: "failed",
          error: message,
          at: now(),
        });
        completed += 1;
      }
      updated[sceneIndex] = { ...scene, editedName: targetName };
      await flushJournal();
      continue;
    }
    const newFiles: SceneFile[] = [];
    for (const entry of scene.files) {
      if (isCancelled()) break;
      if (completed % 20 === 0 || Date.now() - lastUpdate > 300) {
        onProgress?.({ completed, total: totalFiles, message: `${targetName}: ${entry.name}` });
        lastUpdate = Date.now();
      }
      try {
        await copyFile(entry.handle, sceneDirectory, entry.name);
        const destinationHandle = await sceneDirectory.getFileHandle(entry.name);
        const sourceDirectory = entry.sourceDirectory ?? rootDirectory;
        const sourceName = entry.sourceName ?? entry.name;
        await sourceDirectory.removeEntry(sourceName);
        const thumbUrl = newFiles.length < 4
          ? await thumbnailLoader(await destinationHandle.getFile(), 120)
          : null;
        newFiles.push({
          ...entry,
          handle: destinationHandle,
          sourceDirectory: undefined,
          sourceName: entry.name,
          relativePath: `${targetName}/${entry.name}`,
          thumbUrl,
        });
        operations.push({
          type: "copy_remove",
          category: "JPG",
          source: entry.relativePath ?? sourceName,
          destination: `${directSceneOutput ? "" : "JPG/"}${targetName}/${entry.name}`,
          status: "completed",
          at: now(),
        });
      } catch (error) {
        newFiles.push(entry);
        operations.push({
          type: "copy_remove",
          category: "JPG",
          source: entry.relativePath ?? entry.sourceName ?? entry.name,
          destination: `${directSceneOutput ? "" : "JPG/"}${targetName}/${entry.name}`,
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
          at: now(),
        });
      }
      completed += 1;
      if (completed % 10 === 0) await flushJournal();
    }
    updated[sceneIndex] = {
      ...scene,
      folderName: targetName,
      editedName: targetName,
      sceneDir: sceneDirectory,
      files: newFiles,
    };
  }

  await flushJournal();
  if (!isCancelled()) {
    for (const sourceFolderName of sourceFolderNames) {
      await pruneEmptyDirectoryTree({
        parent: rootDirectory,
        directoryName: sourceFolderName,
        relativePath: sourceFolderName,
        removed: removedSourceFolders,
        onSuppressedError,
      });
    }
  }
  const finalizers: Array<() => Promise<unknown>> = [() => clearCheckpoint(checkpointId)];
  if (reportDirectory) {
    finalizers.push(
      () => writeReport(reportDirectory, "scene_boundaries.json", JSON.stringify({
        version: 1,
        boundaries: boundaryDecisions,
        createdAt: now(),
      }, null, 2)),
      () => writeReport(reportDirectory, "scene_corrections.json", JSON.stringify({
        version: 1,
        corrections: sceneCorrections,
        createdAt: now(),
      }, null, 2)),
      () => writeReport(reportDirectory, "scene_corrections.csv", makeCSV(
        ["project_id", "boundary_index", "boundary_file", "previous_decision", "corrected_decision", "action", "reason", "created_at"],
        sceneCorrections.map((item) => [
          item.projectId,
          String(item.boundaryIndex),
          item.boundaryFileName,
          item.previousDecision,
          item.correctedDecision,
          item.action,
          item.reason ?? "",
          item.createdAt,
        ]),
      )),
    );
    if (accuracyReport) {
      finalizers.push(() => writeReport(reportDirectory, "scene_accuracy_report.json", JSON.stringify({
        ...accuracyReport,
        createdAt: now(),
      }, null, 2)));
    }
  }
  await Promise.all(finalizers.map(async (finalize) => {
    try {
      await finalize();
    } catch (error) {
      onSuppressedError(error);
    }
  }));

  return { scenes: updated, jpgBaseDirectory, totalFiles, operations, removedSourceFolders };
}

export async function renameConfirmedFieldScenes({
  scenes,
  jpgBaseDirectory,
  renameDirectory = renameDirHandle,
  onSuppressedError = (error) => console.error("[OLIVIA] Suppressed error", error),
}: {
  scenes: readonly FieldScene[];
  jpgBaseDirectory: FileSystemDirectoryHandle;
  renameDirectory?: typeof renameDirHandle;
  onSuppressedError?: (error: unknown) => void;
}): Promise<FieldScene[]> {
  const updated = [...scenes];
  for (let index = 0; index < updated.length; index += 1) {
    const scene = updated[index];
    if (scene.editedName === scene.folderName || !scene.sceneDir) continue;
    try {
      const newDirectory = await renameDirectory(jpgBaseDirectory, scene.folderName, scene.editedName, scene.sceneDir);
      const newFiles = scene.files.map((file) => ({ ...file }));
      for (const photo of newFiles) {
        try {
          photo.handle = await newDirectory.getFileHandle(photo.name);
        } catch (error) {
          onSuppressedError(error);
        }
      }
      updated[index] = {
        ...scene,
        folderName: scene.editedName,
        sceneDir: newDirectory,
        files: newFiles,
      };
    } catch (error) {
      onSuppressedError(error);
    }
  }
  return updated;
}
