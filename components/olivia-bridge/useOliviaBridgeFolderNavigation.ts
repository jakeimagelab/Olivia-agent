"use client";

import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from "react";

import { bridgeFolderBreadcrumbs, bridgeFolderKey, bridgeRemoteParentFolder, type BridgeFolderTreeEntry } from "@/lib/photo-bridge/folderTree";
import type { BridgeFolderCatalog } from "@/components/olivia-bridge/useOliviaBridgeFolderCatalog";
import type { BridgeFolderTrailItem } from "@/lib/photo-bridge/recentFolder";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";

type LoadDirectory = (
  directory: FileSystemDirectoryHandle,
  trail: BridgeFolderTrailItem[],
) => Promise<void>;

type FolderHistory = { rootKey: string; entries: BridgeFolderTreeEntry[]; index: number; previousRootPath?: string };
type RemoteRootMove = { rootKey: string; selection: RemoteNasSelection; entries: BridgeFolderTreeEntry[]; generation: number };
const EMPTY_EXPANSION: Readonly<Record<string, boolean>> = {};
const EMPTY_FOLDERS: readonly BridgeFolderTreeEntry[] = [];

export function useOliviaBridgeFolderNavigation({
  root,
  activeFolder,
  awaitingFolderScan,
  folderError,
  catalog,
  onLocalRootUp,
  loadDirectory,
  loadRemoteDirectory,
  openRemoteRoot,
  getFolderLoadGeneration,
  restoreLastFolder,
}: {
  root: BridgeFolderTreeEntry | null;
  activeFolder: BridgeFolderTreeEntry | null;
  awaitingFolderScan: boolean;
  folderError: boolean;
  catalog: BridgeFolderCatalog;
  onLocalRootUp: () => void;
  loadDirectory: LoadDirectory;
  loadRemoteDirectory: (selection: RemoteNasSelection) => Promise<void>;
  openRemoteRoot: (selection: RemoteNasSelection, onActivate: () => void) => Promise<void>;
  getFolderLoadGeneration: () => number;
  restoreLastFolder: () => Promise<void>;
}) {
  const [history, setHistory] = useState<FolderHistory>();
  const [expansion, setExpansion] = useState<{ rootKey: string; paths: Record<string, boolean> }>();
  const [rootMove, setRootMove] = useState<RemoteRootMove>();
  const rootKey = root ? bridgeFolderKey(root) : "";
  // Repeated Up follows the pending destination while the current tree and photos stay visible.
  const pendingRootMove = awaitingFolderScan && rootMove?.rootKey === rootKey
    && rootMove.generation === getFolderLoadGeneration() ? rootMove : undefined;
  const expanded = expansion?.rootKey === rootKey ? expansion.paths : EMPTY_EXPANSION;
  const activeHistory = history?.rootKey === rootKey ? history : undefined;
  const historyFolder = activeHistory?.entries[activeHistory.index];
  const activeEntry = (awaitingFolderScan && !pendingRootMove ? historyFolder : undefined) ?? activeFolder;
  const activeIndex = historyFolder?.path === activeEntry?.path
    ? activeHistory?.index ?? -1
    : activeHistory?.entries.findLastIndex((entry) => entry.path === activeEntry?.path) ?? -1;
  const visited = useMemo(() => activeIndex >= 0 && activeHistory
    ? activeHistory.entries.slice(0, activeIndex + 1)
    : activeEntry ? [activeEntry] : [], [activeEntry, activeHistory, activeIndex]);
  const crumbs = useMemo(() => bridgeFolderBreadcrumbs(root, activeEntry), [root, activeEntry]);
  const { listings, loadChildren } = catalog;
  const currentListing = activeFolder ? listings[bridgeFolderKey(activeFolder)] : undefined;
  const children = currentListing?.folders ?? EMPTY_FOLDERS;
  const parent = pendingRootMove ? undefined : crumbs.at(-2);
  const remoteRoot = root?.kind === "remote" ? pendingRootMove?.selection ?? root.selection : null;
  const remoteParent = useMemo(() => remoteRoot ? bridgeRemoteParentFolder(remoteRoot) : null, [remoteRoot]);

  useEffect(() => {
    if (activeFolder) loadChildren(activeFolder);
  }, [activeFolder, loadChildren]);

  const setFolderExpanded = useCallback((path: string, open: boolean) => {
    setExpansion((previous) => ({ rootKey, paths: {
      ...(previous?.rootKey === rootKey ? previous.paths : {}), [path]: open,
    } }));
  }, [rootKey]);

  const expandTrail = useCallback((entry: BridgeFolderTreeEntry) => {
    const targetCrumbs = bridgeFolderBreadcrumbs(root, entry);
    setExpansion((previous) => {
      const paths = { ...(previous?.rootKey === rootKey ? previous.paths : {}) };
      for (const crumb of crumbs) paths[crumb.path] ??= true;
      for (const crumb of targetCrumbs) paths[crumb.path] = true;
      return { rootKey, paths };
    });
  }, [crumbs, root, rootKey]);

  const load = useCallback((entry: BridgeFolderTreeEntry) => {
    expandTrail(entry);
    if (entry.kind === "remote") {
      void loadRemoteDirectory(entry.selection);
    } else {
      void loadDirectory(entry.trail[entry.trail.length - 1].handle, entry.trail);
    }
  }, [expandTrail, loadDirectory, loadRemoteDirectory]);

  const openTreeFolder = useCallback((entry: BridgeFolderTreeEntry) => {
    if (!rootKey) return;
    if (activeEntry?.path === entry.path && !folderError) {
      expandTrail(entry);
      return;
    }
    const entries = visited.at(-1)?.path === entry.path ? visited : [...visited, entry];
    setHistory({ rootKey, entries, index: entries.length - 1, previousRootPath: activeHistory?.previousRootPath });
    load(entry);
  }, [activeEntry, activeHistory, expandTrail, folderError, load, rootKey, visited]);

  const openBreadcrumb = useCallback((index: number) => {
    const crumb = crumbs[index];
    if (crumb) openTreeFolder(crumb);
  }, [crumbs, openTreeFolder]);

  const openParent = useCallback(() => {
    if (parent) {
      openTreeFolder(parent);
    } else if (root?.kind === "local") {
      onLocalRootUp();
    } else if (remoteRoot && remoteParent) {
      const entries = [...(pendingRootMove?.entries ?? visited), remoteParent];
      const nextRootKey = bridgeFolderKey(remoteParent);
      const previousRoots = bridgeFolderBreadcrumbs(remoteParent, root);
      loadChildren(remoteParent);
      void openRemoteRoot(remoteParent.selection, () => {
        setHistory({ rootKey: nextRootKey, entries, index: entries.length - 1, previousRootPath: remoteRoot.path });
        setExpansion((previous) => {
          const paths = { ...(previous?.rootKey === rootKey ? previous.paths : {}) };
          for (const crumb of previousRoots) paths[crumb.path] = true;
          return { rootKey: nextRootKey, paths };
        });
      });
      setRootMove({ rootKey, selection: remoteParent.selection, entries, generation: getFolderLoadGeneration() });
    }
  }, [getFolderLoadGeneration, loadChildren, onLocalRootUp, openRemoteRoot, openTreeFolder, parent, pendingRootMove, remoteParent, remoteRoot, root, rootKey, visited]);

  const moveHistory = useCallback((step: -1 | 1) => {
    if (!activeHistory || activeIndex < 0) return;
    const index = activeIndex + step;
    const entry = activeHistory.entries[index];
    if (!entry) return;
    setHistory({ ...activeHistory, index });
    load(entry);
  }, [activeHistory, activeIndex, load]);

  const handleFolderShortcut = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (!rootKey || !event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return false;
    if (event.key === "ArrowUp") openParent();
    else if (event.code === "BracketLeft") moveHistory(-1);
    else if (event.code === "BracketRight") moveHistory(1);
    else if (event.key === "ArrowDown") {
      const path = event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-bridge-folder-path]")?.dataset.bridgeFolderPath
        : undefined;
      const child = children.find((entry) => entry.path === path);
      if (child) {
        event.currentTarget.focus({ preventScroll: true });
        openTreeFolder(child);
      }
    } else return false;
    event.preventDefault();
    return true;
  }, [children, moveHistory, openParent, openTreeFolder, rootKey]);

  const restoreBrowserFolder = useCallback(() => {
    void restoreLastFolder();
  }, [restoreLastFolder]);

  return {
    activePath: activeEntry?.path ?? "",
    selectedPath: activeEntry?.path === root?.path ? activeHistory?.previousRootPath : undefined,
    crumbs,
    children,
    childrenPending: Boolean(activeFolder && !currentListing),
    expanded,
    setFolderExpanded,
    canGoBack: activeIndex > 0,
    canGoForward: activeIndex >= 0 && activeIndex + 1 < (activeHistory?.entries.length ?? 0),
    canGoUp: Boolean(parent || remoteParent),
    isLocalRoot: root?.kind === "local" && !parent,
    openParent,
    moveHistory,
    openTreeFolder,
    openBreadcrumb,
    restoreBrowserFolder,
    handleFolderShortcut,
  };
}
