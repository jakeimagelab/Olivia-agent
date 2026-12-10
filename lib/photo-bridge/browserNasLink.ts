import {
  BRIDGE_NAS_RECENT_LIMIT, BRIDGE_NAS_SEARCH_MS, readBridgeNasFolderSignature, type BridgeNasFolderSignature,
} from "@/lib/photo-bridge/nasFolderLink";
import { normalizeRemoteNasRelativePath } from "@/lib/remote-nas/path";
import { remoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";

const RECENT_NAS_KEY = "olivia-bridge-recent-nas-folders";

export function readRecentNasFolders(): string[] {
  try {
    const paths: unknown = JSON.parse(localStorage.getItem(RECENT_NAS_KEY) ?? "[]");
    if (Array.isArray(paths)) return paths.filter((entry): entry is string => typeof entry === "string" && Boolean(entry)).slice(0, BRIDGE_NAS_RECENT_LIMIT);
  } catch {
    // The worker can still search its configured roots.
  }
  return [];
}

export function rememberBridgeRecentNasFolder(selection: RemoteNasSelection): void {
  try {
    const path = normalizeRemoteNasRelativePath(selection.path);
    if (!path) return;
    const recent = [path, ...readRecentNasFolders().filter((entry) => entry !== path)].slice(0, BRIDGE_NAS_RECENT_LIMIT);
    localStorage.setItem(RECENT_NAS_KEY, JSON.stringify(recent));
  } catch {
    // A blocked browser store does not prevent NAS search.
  }
}

async function* readLocalEntries(directory: FileSystemDirectoryHandle) {
  const entries = (directory as FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries();
  for await (const [name, handle] of entries) {
    yield { name, directory: handle.kind === "directory" ? handle as FileSystemDirectoryHandle : undefined, file: handle.kind === "file" };
  }
}

export async function findLocalFolderOnNas(
  directory: FileSystemDirectoryHandle, trail: readonly string[], signal: AbortSignal, previousPath?: string,
) {
  const deadline = Date.now() + BRIDGE_NAS_SEARCH_MS;
  const signature = await readBridgeNasFolderSignature(directory, readLocalEntries, () => !signal.aborted && Date.now() < deadline);
  return findNasFolderByTrail(trail, signal, signature, previousPath);
}

const unknownSignature: BridgeNasFolderSignature = { folders: [], jpgCount: 0, rawCount: 0, sample: [], complete: false };

export function findNasFolderByTrail(
  trail: readonly string[], signal: AbortSignal, signature = unknownSignature, previousPath?: string,
) {
  signal.throwIfAborted();
  const recentPaths = readRecentNasFolders();
  if (previousPath) recentPaths.unshift(previousPath);
  return remoteWorkerNasDataSource.lookupBridgeFolder({
    mode: "find", trail: trail.slice(-3), signature,
    recentPaths: [...new Set(recentPaths)].slice(0, BRIDGE_NAS_RECENT_LIMIT),
  }, signal);
}
