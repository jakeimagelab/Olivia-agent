"use client";

import { useCallback } from "react";

import type { BridgeFolderTreeEntry } from "@/lib/photo-bridge/folderTree";
import type { BridgeFolderTrailItem } from "@/lib/photo-bridge/recentFolder";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";

type LoadDirectory = (
  directory: FileSystemDirectoryHandle,
  trail: BridgeFolderTrailItem[],
) => Promise<void>;

export function useOliviaBridgeFolderNavigation({
  breadcrumbs,
  loadDirectory,
  loadRemoteDirectory,
  restoreLastFolder,
}: {
  breadcrumbs: BridgeFolderTrailItem[];
  loadDirectory: LoadDirectory;
  loadRemoteDirectory: (selection: RemoteNasSelection) => Promise<void>;
  restoreLastFolder: () => Promise<void>;
}) {
  const openTreeFolder = useCallback((entry: BridgeFolderTreeEntry) => {
    if (entry.kind === "remote") {
      void loadRemoteDirectory(entry.selection);
    } else {
      void loadDirectory(entry.trail[entry.trail.length - 1].handle, entry.trail);
    }
  }, [loadDirectory, loadRemoteDirectory]);

  const openBreadcrumb = useCallback((index: number) => {
    const item = breadcrumbs[index];
    if (item) void loadDirectory(item.handle, breadcrumbs.slice(0, index + 1));
  }, [breadcrumbs, loadDirectory]);

  const restoreBrowserFolder = useCallback(() => {
    void restoreLastFolder();
  }, [restoreLastFolder]);

  return {
    openTreeFolder,
    openBreadcrumb,
    restoreBrowserFolder,
  };
}
