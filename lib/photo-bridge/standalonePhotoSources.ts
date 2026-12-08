import { collectRenameSourceFiles } from "@/lib/photoRename/renamePlan";
import { resolveBridgeLocalJpgs } from "@/lib/photo-bridge/standaloneLocalFiles";
import { isDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";
import { createPersonSelectRemoteDataSource, remoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";

import type { RemoteNasDataSource } from "@/lib/remote-nas/types";

const personSelectNas = createPersonSelectRemoteDataSource();
export function bridgePhotoNasSource(path: string) {
  return /^root-\d+(?:\/|$)/u.test(path) ? personSelectNas : remoteWorkerNasDataSource;
}

function excludedDirectory(name: string) {
  return name.toLowerCase() === "selected_raw" || isDeliveredRoundFolder(name.normalize("NFC"));
}

export async function listStandaloneLocalJpgs(root: FileSystemDirectoryHandle, selectedPaths?: readonly string[]) {
  if (selectedPaths) return resolveBridgeLocalJpgs(root, selectedPaths);
  return (await collectRenameSourceFiles(root, true))
    .filter(({ name, path }) => /\.jpe?g$/iu.test(name) && !path.split("/").slice(0, -1).some(excludedDirectory));
}

export async function listStandaloneNasJpgs(directory: string, signal?: AbortSignal, dataSource: RemoteNasDataSource = bridgePhotoNasSource(directory)) {
  const files: { name: string; path: string; size: number }[] = [];
  const pending = [directory];
  while (pending.length) {
    signal?.throwIfAborted();
    const folder = await dataSource.listFolder(pending.pop()!, { signal });
    for (const entry of folder.entries) {
      if (!entry.path.startsWith(`${directory}/`)) continue;
      if (entry.kind === "directory") {
        if (!excludedDirectory(entry.name)) pending.push(entry.path);
      } else if (/\.jpe?g$/iu.test(entry.name) && entry.sizeBytes !== null) {
        files.push({ name: entry.name, path: entry.path.slice(directory.length + 1), size: entry.sizeBytes });
      }
    }
  }
  return files;
}
