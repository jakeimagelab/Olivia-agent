"use client";

import { useEffect, useState } from "react";
import { rememberBridgeRecentNasFolder } from "@/lib/photo-bridge/browserNasLink";
import { rememberBridgeNasFolderLink } from "@/lib/photo-bridge/recentFolder";
import { resolveRawMatchNas, type RawNasMatch } from "@/lib/photo-bridge/resolveRawMatchNas";
import type { BridgePhotoToolTarget } from "@/lib/photo-bridge/photoToolLink";

export function useRawMatchNasPath(target: BridgePhotoToolTarget | null, canSearch: boolean, useSelection: boolean) {
  const explicit = target?.nasPath ?? target?.row?.nas_path ?? undefined;
  const localPath = target?.localPath;
  const pending = !explicit && Boolean(localPath && (target?.root || useSelection && target?.row?.selected_files.length));
  const [result, setResult] = useState<{ target: BridgePhotoToolTarget; useSelection: boolean; match?: RawNasMatch }>();
  const found = result?.target === target && result.useSelection === useSelection ? result : undefined;

  useEffect(() => {
    if (!target || !localPath || !pending || !canSearch || found) return;
    const controller = new AbortController();
    const find = async () => {
      const match = await resolveRawMatchNas(target, localPath, useSelection, controller.signal);
      if (controller.signal.aborted) return;
      setResult({ target, useSelection, match });
      if (match) {
        rememberBridgeRecentNasFolder(match.selection);
        if (match.wholeFolderVerified && target.root) {
          void rememberBridgeNasFolderLink({ directory: target.root, selection: match.selection }).catch(() => undefined);
        }
      }
    };
    void find().catch(() => {
      if (!controller.signal.aborted) setResult({ target, useSelection });
    });
    return () => controller.abort();
  }, [canSearch, found, localPath, pending, target, useSelection]);

  return { nasPath: explicit ?? found?.match?.selection.path, nasPhotoPaths: found?.match?.photoPaths,
    linking: pending && canSearch && !found };
}
