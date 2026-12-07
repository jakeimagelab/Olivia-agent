"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { bridgeFolderDisplayPath, bridgeFolderKey, listBridgeFolderChildren, type BridgeFolderTreeEntry } from "@/lib/photo-bridge/folderTree";

const FOLDER_LIST_TTL = 30_000;

export type BridgeFolderCatalog = {
  listings: Record<string, {
    folders?: BridgeFolderTreeEntry[];
    displayPath?: string;
    error?: true;
  }>;
  loadChildren: (folder: BridgeFolderTreeEntry, retry?: boolean) => void;
};

export function useOliviaBridgeFolderCatalog(): BridgeFolderCatalog {
  const [listings, setListings] = useState<BridgeFolderCatalog["listings"]>({});
  const requests = useRef(new Map<string, AbortController>());
  const checkedAt = useRef(new Map<string, number>());

  useEffect(() => {
    const pending = requests.current;
    return () => {
      for (const request of pending.values()) request.abort();
      pending.clear();
    };
  }, []);

  const loadChildren = useCallback((folder: BridgeFolderTreeEntry, retry = false) => {
    const key = bridgeFolderKey(folder);
    if (requests.current.has(key)) return;
    if (!retry && Date.now() - (checkedAt.current.get(key) ?? 0) < FOLDER_LIST_TTL) return;
    const controller = new AbortController();
    requests.current.set(key, controller);
    if (retry) setListings((current) => ({ ...current, [key]: { ...current[key], error: undefined } }));

    void listBridgeFolderChildren(folder, controller.signal).then(({ folders, displayPath }) => {
      if (controller.signal.aborted) return;
      setListings((current) => {
        const previous = new Map(current[key]?.folders?.map((entry) => [entry.path, entry]));
        return {
          ...current,
          [key]: {
            displayPath,
            folders: folders.map((entry) => previous.get(entry.path) ?? entry),
          },
        };
      });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[olivia-bridge] Failed to read folder tree", { path: folder.path, displayPath: bridgeFolderDisplayPath(folder), error });
      setListings((current) => ({
        ...current,
        [key]: { ...current[key], error: true },
      }));
    }).finally(() => {
      if (controller.signal.aborted) return;
      requests.current.delete(key);
      checkedAt.current.set(key, Date.now());
    });
  }, []);

  return { listings, loadChildren };
}
