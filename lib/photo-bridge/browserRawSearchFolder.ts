import { bridgeNasPhotoKind } from "@/lib/photo-bridge/nasFolderLink";
import { BRIDGE_LOCAL_WORKER_ID } from "@/lib/photo-bridge/rawCopyPayload";
import { findBridgeNasFolderLink, readBridgeNasFolderLinks, rememberBridgeNasFolderLink } from "@/lib/photo-bridge/recentFolder";
import { createRemoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
import type { BridgeRawSearchPayload } from "@/lib/selectMatch/bridgeRawCopyTypes";
import { isRawSearchSourceName, RAW_FOLDER_SAMPLE_BYTES, RAW_FOLDER_SAMPLE_LIMIT, type RawSearchFolderSample } from "@/lib/selectMatch/rawSearchFolderLookup";

/** Queue wait plus the worker's own search. Real lookups took 17-20 seconds, so 14 seconds dropped good answers. */
export const DROPPED_RAW_FOLDER_TIMEOUT_MS = 45_000;

type SourceKind = BridgeRawSearchPayload["sourceKind"];
export type RawSearchDirectory = { sourceKind: SourceKind; path: string; label: string };

async function readRawSamples(directory: FileSystemDirectoryHandle, signal: AbortSignal) {
  const folders = [{ directory, prefix: "" }];
  const samples: RawSearchFolderSample[] = [];
  for (const folder of folders) {
    const handle = folder.directory as FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> };
    for await (const entry of handle.values()) {
      signal.throwIfAborted();
      if (!isRawSearchSourceName(entry.name)) continue;
      const relativePath = folder.prefix + entry.name;
      if (entry.kind === "directory" && folders.length < 256) {
        folders.push({ directory: entry as FileSystemDirectoryHandle, prefix: relativePath + "/" });
      }
      if (entry.kind !== "file" || bridgeNasPhotoKind(entry.name) !== "raw") continue;
      const file = await (entry as FileSystemFileHandle).getFile();
      if (!file.size) continue;
      const header = await file.slice(0, RAW_FOLDER_SAMPLE_BYTES).arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", header);
      const headerSha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
      samples.push({ relativePath, size: file.size, headerSha256 });
      if (samples.length === RAW_FOLDER_SAMPLE_LIMIT) return samples;
    }
  }
  return samples;
}

export async function resolveDroppedRawSearchFolder(
  directory: FileSystemDirectoryHandle,
  sources: readonly SourceKind[],
  signal: AbortSignal,
): Promise<RawSearchDirectory> {
  if (!isRawSearchSourceName(directory.name)) throw new Error("RAW 원본이 있는 폴더를 놓아 주세요.");
  const links = await readBridgeNasFolderLinks("raw-search").catch(() => []);
  const linked = await findBridgeNasFolderLink(directory, links).catch(() => undefined);
  signal.throwIfAborted();
  if (linked?.selection.workerPath && linked.sourceKind && sources.includes(linked.sourceKind)) {
    return {
      path: [linked.selection.workerPath, ...linked.childNames].join("/"),
      label: [linked.selection.displayPath, ...linked.childNames].join("/").normalize("NFC"),
      sourceKind: linked.sourceKind,
    };
  }
  if (!sources.length) throw new Error("Mac Studio 또는 이 Mac의 Olivia Worker를 연결하고 다시 놓아 주세요.");

  const samples = await readRawSamples(directory, signal);
  if (!samples.length) throw new Error("드롭한 폴더에서 확인할 RAW 파일을 찾지 못했습니다.");
  const choices = await Promise.all(sources.map(async (sourceKind) => {
    const worker = createRemoteWorkerNasDataSource({
      timeoutMs: DROPPED_RAW_FOLDER_TIMEOUT_MS, targetWorker: sourceKind === "local" ? BRIDGE_LOCAL_WORKER_ID : undefined,
    });
    const selection = await worker.lookupRawSearchFolder({ folderName: directory.name, samples }, signal);
    return { sourceKind, selection };
  }));
  signal.throwIfAborted();
  const matches = choices.filter(({ selection }) => selection?.workerPath);
  if (matches.length > 1) throw new Error("두 워커에 일치하는 폴더가 있습니다. 폴더 선택에서 사용할 저장소를 지정해 주세요.");
  const match = matches[0];
  if (!match?.selection?.workerPath) {
    throw new Error("연결된 워커에서 드롭한 폴더를 찾지 못했습니다. 저장소 연결을 확인하거나 폴더 선택을 사용해 주세요.");
  }
  const { sourceKind, selection } = match;
  void rememberBridgeNasFolderLink({ directory, selection, sourceKind }, "raw-search").catch(() => undefined);
  return { sourceKind, path: match.selection.workerPath, label: selection.displayPath };
}
