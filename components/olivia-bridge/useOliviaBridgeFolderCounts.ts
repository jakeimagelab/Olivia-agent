"use client";

import { useEffect, useRef, useState } from "react";

import { bridgeFileKind } from "@/lib/photo-bridge/bridgeFiles";
import { isDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";

const FOLDER_COUNT_CONCURRENCY = 3;

export async function countOliviaBridgeFolderImages(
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
        count += await countOliviaBridgeFolderImages(handle as FileSystemDirectoryHandle, depth + 1, signal);
        continue;
      }
      const kind = bridgeFileKind(name);
      if (kind === "jpg" || kind === "raw") count += 1;
    }
  } catch {
    return count;
  }
  return count;
}

export function useOliviaBridgeFolderCounts(
  folderKey: string | null,
  folders: readonly FileSystemDirectoryHandle[],
  total: number,
  knownCounts: Record<string, number> | undefined,
  ready: boolean,
) {
  const [counts, setCounts] = useState<Record<string, Record<string, number>>>({});
  const [totals, setTotals] = useState<Record<string, number>>({});
  const checkedAt = useRef(new Map<string, number>());

  useEffect(() => {
    if (!folderKey || !ready) return;
    setTotals((current) => current[folderKey] === total ? current : { ...current, [folderKey]: total });
  }, [folderKey, ready, total]);

  useEffect(() => {
    if (!folderKey || !ready) return;
    if (knownCounts) {
      setCounts((current) => ({ ...current, [folderKey]: knownCounts }));
      return;
    }
    if (!folders.length || Date.now() - (checkedAt.current.get(folderKey) ?? 0) < 30_000) return;

    const controller = new AbortController();
    const { signal } = controller;
    let cursor = 0;

    const scanNext = async () => {
      while (!signal.aborted) {
        const index = cursor;
        cursor += 1;
        const folder = folders[index];
        if (!folder) return;
        const count = await countOliviaBridgeFolderImages(folder, 0, signal);
        if (signal.aborted) return;
        setCounts((current) => ({
          ...current,
          [folderKey]: { ...current[folderKey], [folder.name.normalize("NFC")]: count },
        }));
      }
    };

    const workerCount = Math.min(FOLDER_COUNT_CONCURRENCY, folders.length);
    void Promise.all(Array.from({ length: workerCount }, scanNext)).then(() => {
      if (!signal.aborted) checkedAt.current.set(folderKey, Date.now());
    });

    return () => controller.abort();
  }, [folderKey, folders, knownCounts, ready]);

  return { folderImageCounts: counts, folderTotals: totals };
}
