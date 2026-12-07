"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { bridgeFileKind } from "@/lib/photo-bridge/bridgeFiles";
import { isDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";

import { bridgeFolderKey, type BridgeFolderTreeEntry } from "@/lib/photo-bridge/folderTree";
import { listStandaloneNasJpgs } from "@/lib/photo-bridge/standalonePhotoSources";

export async function countOliviaBridgeFolderJpgs(
  directory: FileSystemDirectoryHandle,
  depth = 0,
  signal?: AbortSignal,
): Promise<number> {
  if (depth > 5) return 0;
  let count = 0;
  const iterable = directory as FileSystemDirectoryHandle & {
    entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  };
  try {
    for await (const [name, handle] of iterable.entries()) {
      if (signal?.aborted) return count;
      if (name.startsWith(".")) continue;
      if (handle.kind === "directory") {
        if (isDeliveredRoundFolder(name)) continue;
        count += await countOliviaBridgeFolderJpgs(handle as FileSystemDirectoryHandle, depth + 1, signal);
        continue;
      }
      const kind = bridgeFileKind(name);
      if (kind === "jpg") count += 1;
    }
  } catch {
    return count;
  }
  return count;
}

export function useOliviaBridgeFolderCounts(
  folderKey: string | null,
  total: number,
  knownCounts: Record<string, number> | undefined,
  ready: boolean,
) {
  const [counts, setCounts] = useState<Record<string, Record<string, number>>>({});
  const [totals, setTotals] = useState<Record<string, number>>({});
  const pending = useRef(new Map<string, AbortController>());
  const checked = useRef(new Set<string>());

  useEffect(() => {
    if (!folderKey || !ready) return;
    setTotals((current) => current[folderKey] === total ? current : { ...current, [folderKey]: total });
    if (knownCounts) setCounts((current) => ({ ...current, [folderKey]: knownCounts }));
  }, [folderKey, knownCounts, ready, total]);

  const countExpandedFolder = useCallback((folder: BridgeFolderTreeEntry) => {
    const key = bridgeFolderKey(folder);
    if (checked.current.has(key) || pending.current.has(key)) return;
    const controller = new AbortController();
    pending.current.set(key, controller);
    const count = folder.kind === "local"
      ? countOliviaBridgeFolderJpgs(folder.trail.at(-1)!.handle, 0, controller.signal)
      : listStandaloneNasJpgs(folder.selection.path, controller.signal).then((files) => files.length);
    void count.then((total) => {
      if (controller.signal.aborted) return;
      checked.current.add(key);
      setTotals((current) => ({ ...current, [key]: total }));
    }).catch(() => undefined).finally(() => pending.current.delete(key));
  }, []);

  useEffect(() => {
    const active = pending.current;
    return () => { for (const request of active.values()) request.abort(); };
  }, []);

  return { folderImageCounts: counts, folderTotals: totals, countExpandedFolder };
}
