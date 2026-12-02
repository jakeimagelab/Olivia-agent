import type { BridgeFolderTrailItem } from "@/lib/photo-bridge/recentFolder";
import { isHiddenSystemFile } from "@/lib/photo/extensions";
import { parentRemoteNasPath, toRemoteNasDisplayPath } from "@/lib/remote-nas/path";
import { createPersonSelectRemoteDataSource, remoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
import type { RemoteNasDataSource, RemoteNasSelection } from "@/lib/remote-nas/types";

export type BridgeFolderTreeEntry = { name: string; path: string } & (
  | { kind: "local"; trail: [BridgeFolderTrailItem, ...BridgeFolderTrailItem[]] }
  | { kind: "remote"; selection: RemoteNasSelection }
);

const folderCollator = new Intl.Collator("ko-KR", { numeric: true, sensitivity: "base" });
const personSelectDataSource = createPersonSelectRemoteDataSource();
const localRoots = new WeakMap<FileSystemDirectoryHandle, number>();
let nextLocalRoot = 0;

function usesPersonSelectRoots(selection: RemoteNasSelection) {
  return selection.rootName === "PERSON_SELECT_ROOTS" || /^root-\d+(?:\/|$)/u.test(selection.path);
}

export function bridgeLocalFolderPath(trail: readonly BridgeFolderTrailItem[]) {
  return trail.map(({ name }) => name).join("/");
}

export function bridgeRemoteFolderEntry(selection: RemoteNasSelection): Extract<BridgeFolderTreeEntry, { kind: "remote" }> {
  return {
    kind: "remote",
    path: selection.path,
    name: (selection.displayPath || toRemoteNasDisplayPath(selection.path)).split("/").at(-1) || selection.rootName,
    selection: usesPersonSelectRoots(selection) ? { ...selection, rootName: "PERSON_SELECT_ROOTS" } : selection,
  };
}

export function bridgeRemoteParentFolder(selection: RemoteNasSelection) {
  const path = parentRemoteNasPath(selection.path);
  if (!path) return null;
  return bridgeRemoteFolderEntry({
    ...selection,
    path,
    displayPath: selection.displayPath.split("/").slice(0, -1).join("/") || toRemoteNasDisplayPath(path),
  });
}

export function bridgeFolderKey(entry: BridgeFolderTreeEntry): string {
  if (entry.kind === "remote") return `remote:${entry.selection.rootName}:${entry.path}`;
  const { handle } = entry.trail[0];
  let id = localRoots.get(handle);
  if (id === undefined) {
    id = ++nextLocalRoot;
    localRoots.set(handle, id);
  }
  return `local:${id}:${entry.path}`;
}

export function bridgeLocalFolderEntry(trail: readonly BridgeFolderTrailItem[]): BridgeFolderTreeEntry | null {
  const first = trail[0];
  if (!first) return null;
  return { kind: "local", path: bridgeLocalFolderPath(trail), name: trail.at(-1)!.name.normalize("NFC"), trail: [first, ...trail.slice(1)] };
}

export function bridgeFolderBreadcrumbs(root: BridgeFolderTreeEntry | null, active: BridgeFolderTreeEntry | null): BridgeFolderTreeEntry[] {
  if (!root || !active || root.kind !== active.kind) return [];
  if (root.path === active.path) return [root];
  if (!active.path.startsWith(`${root.path}/`)) return [];
  if (root.kind === "local" && active.kind === "local") {
    return [root, ...active.trail.slice(root.trail.length).map((_, index) =>
      bridgeLocalFolderEntry(active.trail.slice(0, root.trail.length + index + 1))!)];
  }
  if (root.kind !== "remote" || active.kind !== "remote") return [];
  const relative = active.path.slice(root.path.length + 1).split("/");
  const displayRoot = active.selection.displayPath.split("/").slice(0, -relative.length).join("/") || root.selection.displayPath;
  return [root, ...relative.map((_, index) => {
    if (index === relative.length - 1) return active;
    const suffix = relative.slice(0, index + 1).join("/");
    return bridgeRemoteFolderEntry({
      path: `${root.path}/${suffix}`,
      displayPath: `${displayRoot}/${suffix}`.normalize("NFC"),
      rootName: root.selection.rootName,
    });
  })];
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
    const trail = [...parent.trail, { name, handle: child as FileSystemDirectoryHandle }];
    folders.push(bridgeLocalFolderEntry(trail)!);
  }
  signal.throwIfAborted();
  return { folders: folders.sort((left, right) => folderCollator.compare(left.name, right.name)), displayPath: bridgeFolderDisplayPath(parent) };
}
