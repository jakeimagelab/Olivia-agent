"use client";

import { useEffect, useState } from "react";
import { findLocalFolderOnNas, rememberBridgeRecentNasFolder } from "@/lib/photo-bridge/browserNasLink";
import { resolveBridgeNasFindResult } from "@/lib/photo-bridge/nasFolderLink";
import { rememberBridgeNasFolderLink } from "@/lib/photo-bridge/recentFolder";
import type { BridgePhotoToolTarget } from "@/lib/photo-bridge/photoToolLink";

export function useRawMatchNasPath(target: BridgePhotoToolTarget | null, canSearch: boolean) {
  const explicit = target?.nasPath ?? target?.row?.nas_path ?? undefined;
  const directory = !explicit && target?.localPath ? target.root : null;
  const localPath = target?.localPath;
  const [result, setResult] = useState<{ directory: FileSystemDirectoryHandle; path?: string }>();
  const found = result?.directory === directory ? result : undefined;

  useEffect(() => {
    if (!directory || !localPath || !canSearch || found) return;
    const controller = new AbortController();
    const find = async () => {
      const candidates = await findLocalFolderOnNas(directory, localPath.split("/").filter(Boolean), controller.signal);
      if (controller.signal.aborted) return;
      const selection = resolveBridgeNasFindResult(candidates) === "linked" ? candidates.candidates[0].selection : undefined;
      setResult({ directory, path: selection?.path });
      if (selection) {
        rememberBridgeRecentNasFolder(selection);
        void rememberBridgeNasFolderLink({ directory, selection }).catch(() => undefined);
      }
    };
    void find().catch(() => {
      if (!controller.signal.aborted) setResult({ directory });
    });
    return () => controller.abort();
  }, [canSearch, directory, found, localPath]);

  return { nasPath: explicit ?? found?.path, linking: Boolean(directory && canSearch && !found) };
}
