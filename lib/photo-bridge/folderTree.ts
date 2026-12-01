import type { BridgeFolderTrailItem } from "@/lib/photo-bridge/recentFolder";
import { isHiddenSystemFile } from "@/lib/photo/extensions";
import { toRemoteNasDisplayPath } from "@/lib/remote-nas/path";
import { createPersonSelectRemoteDataSource, remoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
import type { RemoteNasDataSource, RemoteNasSelection } from "@/lib/remote-nas/types";

export type BridgeFolderTreeEntry = { name: string; path: string } & (
  | { kind: "local"; trail: [BridgeFolderTrailItem, ...BridgeFolderTrailItem[]] }
  | { kind: "remote"; selection: RemoteNasSelection }
);

const folderCollator = new Intl.Collator("ko-KR", { numeric: true, sensitivity: "base" });
const personSelectDataSource = createPersonSelectRemoteDataSource();

function usesPersonSelectRoots(selection: RemoteNasSelection) {
  return selection.rootName === "PERSON_SELECT_ROOTS" || /^root-\d+(?:\/|$)/u.test(selection.path);
}

export function bridgeLocalFolderPath(trail: readonly BridgeFolderTrailItem[]) {
  return trail.map(({ name }) => name).join("/");
}

export function bridgeRemoteFolderEntry(selection: RemoteNasSelection): BridgeFolderTreeEntry {
  return {
    kind: "remote",
    path: selection.path,
    name: (selection.displayPath || toRemoteNasDisplayPath(selection.path)).split("/").at(-1) || selection.rootName,
    selection,
  };
}

export function bridgeFolderDisplayPath(entry: BridgeFolderTreeEntry) {
  if (entry.kind === "local") return entry.path.normalize("NFC");
  const selection = entry.selection;
  return usesPersonSelectRoots(selection) ? selection.displayPath : `${selection.rootName} / ${selection.displayPath}`;
}

export async function listBridgeFolderChildren(
  parent: BridgeFolderTreeEntry,
  signal: AbortSignal,
  remoteSource?: RemoteNasDataSource,
): Promise<{ folders: BridgeFolderTreeEntry[]; displayPath: string }> {
  if (parent.kind === "remote") {
    const source = remoteSource ?? (usesPersonSelectRoots(parent.selection) ? personSelectDataSource : remoteWorkerNasDataSource);
    const folder = await source.listFolder(parent.path, { foldersOnly: true, signal });
    return {
      displayPath: bridgeFolderDisplayPath(bridgeRemoteFolderEntry(folder)),
      folders: folder.entries.filter((entry) => entry.kind === "directory").map((entry) => bridgeRemoteFolderEntry({
        path: entry.path,
        displayPath: entry.displayPath,
        rootName: folder.rootName,
      })),
    };
  }

  const handle = parent.trail[parent.trail.length - 1].handle as FileSystemDirectoryHandle & {
    entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  };
  const folders: BridgeFolderTreeEntry[] = [];
  for await (const [name, child] of handle.entries()) {
    signal.throwIfAborted();
    if (child.kind !== "directory" || isHiddenSystemFile(name)) continue;
    const trail: [BridgeFolderTrailItem, ...BridgeFolderTrailItem[]] = [
      ...parent.trail, { name, handle: child as FileSystemDirectoryHandle },
    ];
    folders.push({ kind: "local", name: name.normalize("NFC"), path: bridgeLocalFolderPath(trail), trail });
  }
  signal.throwIfAborted();
  return { folders: folders.sort((left, right) => folderCollator.compare(left.name, right.name)), displayPath: bridgeFolderDisplayPath(parent) };
}
