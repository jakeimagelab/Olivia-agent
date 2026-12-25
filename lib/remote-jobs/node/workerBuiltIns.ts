import { cleanRawDownloadMarks } from "@/lib/selectMatch/node/rawDownloadMarksCleanup";
import { RAW_DOWNLOAD_MARKS_CLEANUP_ACTION } from "@/lib/selectMatch/rawDownloadMarks";
import { randomUUID } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  normalizeRemoteNasRelativePath,
  toRemoteNasDisplayPath,
} from "@/lib/remote-nas/path";
import { NAS_RECONNECT_ACTION, PHOTO_CHECK_RESULTS_ACTION, SELF_CHECK_ACTION } from "@/lib/remote-jobs/internalActions";
import { reconnectNasNow, runSelfCheck } from "@/lib/remote-jobs/node/selfCheck";
import { checkPhotoResults, type PhotoResultCheckProject } from "@/lib/photo-classifier/node/photoResultCheck";
import { REMOTE_NAS_ROOT_NAME } from "@/lib/remote-nas/types";
import { getStorageRoots } from "@/lib/photo-classifier/node/storageConfig";
import { lookupBridgeNasFolder } from "@/lib/photo-bridge/node/nasFolderLink";
import {
  getPersonSelectRoots,
  resolvePersonSelectSourcePath,
  toPersonSelectVirtualPath,
} from "@/lib/person-select/sourceRoots";
import { executeRemoteRawMatchCopy } from "@/lib/selectMatch/node/rawMatchCopy";
import { FIRST_ROUND_JPG_ACTION, type FirstRoundJpgPayload } from "@/lib/photo-workspace/firstRoundJpg";
import { moveFirstRoundJpgsOnWorker } from "@/lib/photo-workspace/node/firstRoundJpgWorker";
import { executeRemoteBridgeRawMatch } from "@/lib/selectMatch/node/remoteBridgeRawMatch";
import { executeBridgeRawCopy, openBridgeRawOutput } from "@/lib/selectMatch/node/bridgeRawCopy";
import { listBridgeRawSearchFolders, lookupBridgeRawSearchFolder } from "@/lib/selectMatch/node/bridgeRawSearchFolders";
import { BRIDGE_FILE_ACTION } from "@/lib/photo-bridge/fileActions";
import { executeBridgeFileAction } from "@/lib/photo-bridge/node/bridgeFileActions";
import { BRIDGE_RAW_CHECKED_ACTION, BRIDGE_RAW_COPY_ACTION, type BridgeRawCopyPayload, type CheckedBridgeRawCopyPayload } from "@/lib/selectMatch/bridgeRawCopyTypes";
import type { RemoteRawMatchCopyPayload } from "@/lib/selectMatch/remoteRawMatch";
import type { RemoteBridgeRawMatchPayload } from "@/lib/selectMatch/remoteBridgeRawMatchTypes";
import {
  workerBooleanValue,
  workerStringValue,
  type WorkerJsonRecord,
} from "../workerPayload";

type BuiltInJob = {
  action: string;
  payload: WorkerJsonRecord;
};

type BuiltInOptions = {
  workerId: string;
  onProgress?: (progress: WorkerJsonRecord) => Promise<void>;
  shouldCancel?: () => Promise<boolean>;
};

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === ""
    || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function listFolder(payload: WorkerJsonRecord): Promise<WorkerJsonRecord> {
  const configuredRoot = process.env.SOURCE_ROOT?.trim() || process.env.OLIVIA_PHOTO_SOURCE_ROOT?.trim();
  if (!configuredRoot) throw new Error("SOURCE_ROOT 또는 OLIVIA_PHOTO_SOURCE_ROOT가 설정되어 있지 않습니다.");
  const rootRequested = workerBooleanValue(payload, "root") === true;
  const requestedPath = workerStringValue(payload, "remote_path") ?? "";
  const relativePath = normalizeRemoteNasRelativePath(requestedPath);
  if (rootRequested && relativePath) {
    throw new Error("LIST_FOLDER의 root와 remote_path를 동시에 지정할 수 없습니다.");
  }
  const foldersOnly = workerBooleanValue(payload, "folders_only") === true;
  const root = await realpath(configuredRoot);
  const target = path.resolve(root, ...relativePath.split("/").filter(Boolean));
  if (!isInside(root, target)) throw new Error("LIST_FOLDER 경로가 SOURCE_ROOT 밖입니다.");
  const targetMetadata = await lstat(target);
  if (targetMetadata.isSymbolicLink() || !targetMetadata.isDirectory()) {
    throw new Error("조회 대상이 안전한 폴더가 아닙니다.");
  }
  const canonicalTarget = await realpath(target);
  if (!isInside(root, canonicalTarget)) {
    throw new Error("LIST_FOLDER 경로가 SOURCE_ROOT 밖을 가리킵니다.");
  }

  const entries: WorkerJsonRecord[] = [];
  for (const entry of await readdir(canonicalTarget, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    if (!entry.isDirectory() && !entry.isFile()) continue;
    if (foldersOnly && !entry.isDirectory()) continue;
    const entryRelativePath = relativePath ? path.posix.join(relativePath, entry.name) : entry.name;
    const metadata = foldersOnly ? null : await stat(path.join(canonicalTarget, entry.name));
    entries.push({
      name: entry.name,
      displayName: entry.name.normalize("NFC"),
      path: entryRelativePath,
      displayPath: toRemoteNasDisplayPath(entryRelativePath),
      type: entry.isDirectory() ? "folder" : "file",
      ...(entry.isFile() && metadata ? { size: metadata.size } : {}),
      modifiedAt: metadata ? metadata.mtime.toISOString() : null,
    });
  }
  const result = {
    ok: true,
    root: REMOTE_NAS_ROOT_NAME,
    path: relativePath,
    displayPath: toRemoteNasDisplayPath(relativePath),
    entries,
  };
  console.info(`[remote-bridge] LIST_FOLDER completed: ${relativePath || "ROOT"}`);
  return result;
}

async function folderModifiedAt(folderPath: string): Promise<string | null> {
  const metadata = await lstat(folderPath).catch(() => null);
  return metadata?.isDirectory() ? metadata.mtime.toISOString() : null;
}

async function listPersonSelectFolder(payload: WorkerJsonRecord): Promise<WorkerJsonRecord> {
  const rootRequested = workerBooleanValue(payload, "root") === true;
  const requestedPath = workerStringValue(payload, "remote_path") ?? "";
  const virtualPath = normalizeRemoteNasRelativePath(requestedPath);
  if (rootRequested && virtualPath) {
    throw new Error("PERSON_SELECT_LIST_FOLDER의 root와 remote_path를 동시에 지정할 수 없습니다.");
  }
  const foldersOnly = workerBooleanValue(payload, "folders_only") === true;
  const includeFolderDates = workerBooleanValue(payload, "include_folder_dates") === true;

  if (!virtualPath) {
    const entries = await Promise.all(getPersonSelectRoots().map(async (root) => ({
      name: root.id,
      displayName: root.label,
      path: root.id,
      displayPath: root.label,
      type: "folder",
      modifiedAt: includeFolderDates ? await folderModifiedAt(root.path) : null,
    })));
    return { ok: true, root: "PERSON_SELECT_ROOTS", path: "", displayPath: "허용 폴더", entries };
  }

  const resolved = await resolvePersonSelectSourcePath(virtualPath);
  const verifyFor = workerStringValue(payload, "verify_originals_for");
  if (verifyFor) {
    const { verifyOriginalFolder } = await import("@/lib/person-select/node/originalJpgManifest");
    return verifyOriginalFolder(verifyFor, virtualPath, resolved.canonicalPath, workerBooleanValue(payload, "preview_raw") === true);
  }
  const entries: WorkerJsonRecord[] = [];
  try {
    for (const entry of await readdir(resolved.canonicalPath, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      if (!entry.isDirectory() && !entry.isFile()) continue;
      if (foldersOnly && !entry.isDirectory()) continue;
      const childAbsolutePath = path.join(resolved.canonicalPath, entry.name);
      const metadata = foldersOnly ? null : await stat(childAbsolutePath);
      const relativePath = path.relative(resolved.root.canonicalPath, childAbsolutePath).split(path.sep).join("/");
      const childPath = toPersonSelectVirtualPath(resolved.root, relativePath);
      entries.push({
        name: entry.name,
        displayName: entry.name.normalize("NFC"),
        path: childPath,
        displayPath: `${resolved.root.label}/${relativePath.split("/").map((part) => part.normalize("NFC")).join("/")}`,
        type: entry.isDirectory() ? "folder" : "file",
        ...(entry.isFile() && metadata ? { size: metadata.size } : {}),
        modifiedAt: metadata ? metadata.mtime.toISOString() : includeFolderDates ? await folderModifiedAt(childAbsolutePath) : null,
      });
    }
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? String((error as NodeJS.ErrnoException).code)
      : "";
    if (code === "EACCES" || code === "EPERM") throw new Error("이 폴더를 읽을 권한이 없어요.");
    if (code === "ENOENT" || code === "ENOTDIR") throw new Error("드라이브가 연결되어 있지 않아요.");
    throw error;
  }
  const displayPath = resolved.relativePath
    ? `${resolved.root.label}/${resolved.relativePath.split("/").map((part) => part.normalize("NFC")).join("/")}`
    : resolved.root.label;
  console.info(`[remote-bridge] PERSON_SELECT_LIST_FOLDER completed: ${virtualPath}`);
  return { ok: true, root: "PERSON_SELECT_ROOTS", path: virtualPath, displayPath, entries };
}

async function checkPhotoWorkFolder(payload: WorkerJsonRecord): Promise<WorkerJsonRecord> {
  const sourceFolderInput = workerStringValue(payload, "source_folder", true);
  if (!sourceFolderInput) throw new Error("NAS Root가 아닌 촬영 폴더를 선택해주세요.");
  const sourceFolder = normalizeRemoteNasRelativePath(sourceFolderInput);
  if (!sourceFolder) throw new Error("NAS Root가 아닌 촬영 폴더를 선택해주세요.");

  const roots = getStorageRoots();
  const workRoot = path.resolve(roots.workRoot);
  const workFolder = path.resolve(workRoot, ...sourceFolder.split("/").filter(Boolean));
  if (!isInside(workRoot, workFolder)) throw new Error("Agentstation 작업 폴더 경로가 안전하지 않습니다.");
  const jpgWorkFolder = path.join(workFolder, "JPG전체");

  let jpgWorkFolderExists = false;
  try {
    const metadata = await lstat(jpgWorkFolder);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
      throw new Error(`Agentstation JPG 작업 경로가 안전한 폴더가 아닙니다: ${jpgWorkFolder}`);
    }
    jpgWorkFolderExists = true;
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? (error as { code?: unknown }).code
      : null;
    if (code !== "ENOENT") throw error;
  }

  return { ok: true, sourceFolder, workFolder, jpgWorkFolder, jpgWorkFolderExists };
}

async function copyTest(): Promise<WorkerJsonRecord> {
  const workerHome = process.env.OLIVIA_WORKER_HOME?.trim() || path.join(homedir(), "OliviaWorker");
  const stateDirectory = process.env.OLIVIA_WORKER_STATE_DIR?.trim() || path.join(workerHome, "state");
  await mkdir(stateDirectory, { recursive: true });
  const marker = randomUUID();
  const source = path.join(stateDirectory, `.copy-test-${marker}.source`);
  const destination = path.join(stateDirectory, `.copy-test-${marker}.destination`);
  try {
    await writeFile(source, marker, "utf8");
    await copyFile(source, destination);
    const copied = await readFile(destination, "utf8");
    if (copied !== marker) throw new Error("COPY_TEST 검증 결과가 원본과 다릅니다.");
    return { ok: true, status: "COPY_TEST_COMPLETED", bytes: Buffer.byteLength(marker) };
  } finally {
    await unlink(source).catch(() => undefined);
    await unlink(destination).catch(() => undefined);
  }
}

export async function executeWorkerBuiltIn(
  job: BuiltInJob,
  options: BuiltInOptions,
): Promise<WorkerJsonRecord> {
  if (job.action === "PING") {
    return { ok: true, status: "PONG", workerId: options.workerId, at: new Date().toISOString() };
  }
  if (job.action === NAS_RECONNECT_ACTION) return reconnectNasNow();
  if (job.action === SELF_CHECK_ACTION) return { ok: true, checkedAt: (await runSelfCheck()).checkedAt };
  if (job.action === "COPY_TEST") return copyTest();
  if (job.action === "LIST_FOLDER") {
    if (job.payload.raw_folder_lookup !== undefined) return lookupBridgeRawSearchFolder(job.payload.raw_folder_lookup);
    if (job.payload.bridge_nas_link !== undefined) return lookupBridgeNasFolder(job.payload.bridge_nas_link);
    if (job.payload.raw_search_folders === true) return listBridgeRawSearchFolders(workerStringValue(job.payload, "remote_path") ?? "");
    return listFolder(job.payload);
  }
  if (job.action === "PERSON_SELECT_LIST_FOLDER") return listPersonSelectFolder(job.payload);
  if (job.action === BRIDGE_FILE_ACTION) {
    return executeBridgeFileAction(job.payload, {
      shouldCancel: options.shouldCancel,
      onProgress: async (current, total, name) => options.onProgress?.({ stage: "ORGANIZING", current, total, message: name }),
    });
  }
  if (job.action === "PHOTO_CHECK_WORK_FOLDER") return checkPhotoWorkFolder(job.payload);
  if (job.action === PHOTO_CHECK_RESULTS_ACTION) return checkPhotoResults((job.payload.projects ?? []) as PhotoResultCheckProject[]);
  if (job.action === FIRST_ROUND_JPG_ACTION) {
    return moveFirstRoundJpgsOnWorker(job.payload as FirstRoundJpgPayload, {
      shouldCancel: options.shouldCancel,
      onProgress: async (current, total, message) => options.onProgress?.({ stage: "ORGANIZING", current, total, message }),
    });
  }
  if (job.action === RAW_DOWNLOAD_MARKS_CLEANUP_ACTION) {
    return cleanRawDownloadMarks(job.payload.outputDir, {
      shouldCancel: options.shouldCancel,
      onProgress: async (current, total, message) => options.onProgress?.({ stage: "ORGANIZING", current, total, message }),
    });
  }
  if (job.action === BRIDGE_RAW_CHECKED_ACTION) {
    const { mode, outputDir } = job.payload;
    if (mode === "open" && typeof outputDir === "string") return openBridgeRawOutput(outputDir);
    if (mode !== "preview" && mode !== "copy" && mode !== "move") {
      throw new Error("RAW 매칭 작업 종류가 올바르지 않습니다.");
    }
    const payload = job.payload as CheckedBridgeRawCopyPayload;
    return executeBridgeRawCopy(payload, {
      shouldCancel: options.shouldCancel,
      onProgress: async (progress) => options.onProgress?.({
        stage: mode === "preview" ? "SCANNING" : mode === "move" ? "ORGANIZING" : "COPYING",
        ...progress,
      }),
    }, payload);
  }
  if (job.action === BRIDGE_RAW_COPY_ACTION) {
    return executeBridgeRawCopy(job.payload as BridgeRawCopyPayload, {
      shouldCancel: options.shouldCancel,
      onProgress: async (progress) => options.onProgress?.({ stage: "COPYING", ...progress }),
    });
  }
  if (job.action === "PHOTO_RAW_MATCH_COPY") {
    return executeRemoteRawMatchCopy(job.payload as RemoteRawMatchCopyPayload, {
      shouldCancel: options.shouldCancel,
      onProgress: async (progress) => options.onProgress?.({
        stage: "copying",
        current: progress.current,
        total: progress.total,
        message: progress.message,
      }),
    });
  }
  if (job.action === "PHOTO_BRIDGE_RAW_MATCH") {
    const workerHome = process.env.OLIVIA_WORKER_HOME?.trim() || path.join(homedir(), "OliviaWorker");
    const stateDirectory = process.env.OLIVIA_WORKER_STATE_DIR?.trim() || path.join(workerHome, "state");
    return executeRemoteBridgeRawMatch(job.payload as RemoteBridgeRawMatchPayload, {
      rootCacheFilePath: path.join(stateDirectory, "raw-match-root-cache.json"),
      shouldCancel: options.shouldCancel,
      onProgress: async (progress) => options.onProgress?.({
        // Remote job progress accepts the shared uppercase stage vocabulary.
        // The API normalizes casing, but an unknown stage rejects the entire
        // worker report and turns a healthy RAW match into a failed job.
        stage: "SCANNING",
        current: progress.current,
        total: progress.total,
        message: progress.message,
      }),
    });
  }
  throw new Error(`내장 실행기가 없는 action입니다: ${job.action}`);
}
