"use client";

import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { BridgeFolderScan } from "@/lib/photo-bridge/bridgeFiles";
import { loadRemoteBridgeVisibleThumbnails } from "@/lib/photo-bridge/remoteThumbnails";

type View = {
  controller: AbortController;
  path: string;
  pending: string[];
  attempted: Set<string>;
  running: boolean;
};

export function useOliviaBridgeRemoteVisibleThumbnails(
  path: string | undefined,
  scan: BridgeFolderScan,
  setScan: Dispatch<SetStateAction<BridgeFolderScan>>,
) {
  const view = useRef<View | undefined>(undefined);
  const current = useRef(scan);
  useEffect(() => { current.current = scan; }, [scan]);
  useEffect(() => {
    if (!path) return;
    const state: View = { path, controller: new AbortController(), pending: [], attempted: new Set(), running: false };
    view.current = state;
    return () => {
      state.controller.abort();
      if (view.current === state) view.current = undefined;
    };
  }, [path]);

  return useCallback((paths: readonly string[]) => {
    const state = view.current;
    if (!state || state.path !== path) return;
    const loaded = new Set(current.current.jpgs.filter((photo) => photo.thumbnailUrl).map((photo) => photo.relativePath));
    state.pending = paths.filter((relativePath) => !loaded.has(relativePath) && !state.attempted.has(relativePath));
    if (state.running || !state.pending.length) return;
    state.running = true;
    const run = async () => {
      while (state.pending.length && !state.controller.signal.aborted) {
        const batch = state.pending.splice(0, 40);
        for (const item of batch) state.attempted.add(item);
        try {
          const thumbnails = await loadRemoteBridgeVisibleThumbnails(state.path, batch, state.controller.signal);
          if (state.controller.signal.aborted) return;
          const urls = new Map(thumbnails.map((item) => [item.relativePath, item.dataUrl]));
          if (urls.size) setScan((previous) => ({
            ...previous,
            jpgs: previous.jpgs.map((photo) => {
              const url = urls.get(photo.relativePath);
              return url && url !== photo.thumbnailUrl && photo.id.startsWith(`${state.path}:`) ? { ...photo, thumbnailUrl: url } : photo;
            }),
          }));
        } catch (error) {
          if (!state.controller.signal.aborted) console.warn("[olivia-bridge] visible NAS thumbnails", error);
        }
      }
    };
    void run().finally(() => { state.running = false; });
  }, [path, setScan]);
}
