"use client";

import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";

import {
  queryBridgeFolderTrailPermission,
  readBridgeRecentFolders,
  rememberBridgeRecentFolders,
  requestBridgeFolderTrailPermission,
  type BridgeFolderTrailItem,
  type BridgeRecentFolder,
} from "@/lib/photo-bridge/recentFolder";

const UNSUPPORTED_DROP = "이 브라우저는 끌어다 놓기를 지원하지 않습니다. [폴더 열기]를 사용하세요.";
type DropFileSystemItem = DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };
type IterableDirectory = FileSystemDirectoryHandle & { values: () => AsyncIterableIterator<FileSystemHandle> };

function isLocalFileMatchTarget(target: EventTarget | null) {
  return target instanceof Element && target.closest('[data-bridge-floating-window="tool-local-file-match"]') !== null;
}

export function useOliviaBridgeLocalOpen({
  loadDirectory,
  loadDroppedFiles,
  pickLocalFolder,
  folderId,
  getFolderLoadGeneration,
}: {
  loadDirectory: (directory: FileSystemDirectoryHandle, trail: BridgeFolderTrailItem[]) => Promise<void>;
  loadDroppedFiles: (files: FileSystemFileHandle[]) => Promise<void>;
  pickLocalFolder: () => void;
  folderId?: string;
  getFolderLoadGeneration: () => number;
}) {
  const dragDepth = useRef(0);
  const openAttempt = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [dropMessage, setDropMessage] = useState("");
  const [recentOpen, setRecentOpen] = useState(false);
  const [recents, setRecents] = useState<BridgeRecentFolder[]>([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const [recentError, setRecentError] = useState("");
  const [unavailable, setUnavailable] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => { setDropMessage(""); }, [folderId]);

  const refreshRecents = useCallback(async () => {
    setRecentLoading(true);
    setRecentError("");
    try {
      const list = await readBridgeRecentFolders();
      setRecents(list);
      const permissions = await Promise.allSettled(list.map(({ trail }) => queryBridgeFolderTrailPermission(trail, "read")));
      const denied = list.filter((_, index) => {
        const result = permissions[index];
        return result.status === "rejected" || result.value === "denied";
      });
      if (denied.length) setUnavailable((current) => new Set([...current, ...denied.map(({ id }) => id)]));
    } catch {
      setRecentError("최근 폴더를 읽지 못했습니다.");
    } finally {
      setRecentLoading(false);
    }
  }, []);

  const toggleRecents = useCallback(() => {
    if (!recentOpen) void refreshRecents();
    setRecentOpen(!recentOpen);
  }, [recentOpen, refreshRecents]);

  const openRecent = useCallback(async (item: BridgeRecentFolder) => {
    const attempt = ++openAttempt.current;
    const generation = getFolderLoadGeneration();
    const directory = item.trail.at(-1)?.handle;
    if (!directory) return;
    try {
      let permission = await queryBridgeFolderTrailPermission(item.trail, "read");
      if (permission === "prompt") permission = await requestBridgeFolderTrailPermission(item.trail, "read");
      if (permission !== "granted") throw new Error("폴더를 열 권한이 없습니다.");
      // Check that the saved directory still exists without walking its contents.
      const iterator = (directory as IterableDirectory).values();
      try { await iterator.next(); } finally { await iterator.return?.(); }
      if (openAttempt.current !== attempt || getFolderLoadGeneration() !== generation) return;
      setRecentOpen(false);
      setDropMessage("");
      await loadDirectory(directory, item.trail);
    } catch {
      if (openAttempt.current === attempt) setUnavailable((current) => new Set([...current, item.id]));
    }
  }, [getFolderLoadGeneration, loadDirectory]);

  const refind = useCallback((id?: string) => {
    openAttempt.current += 1;
    if (id) setUnavailable((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
    setRecentOpen(false);
    setDropMessage("");
    pickLocalFolder();
  }, [pickLocalFolder]);

  const acceptsFiles = (event: DragEvent<HTMLDivElement>) => event.dataTransfer.types.includes("Files");
  const onDragEnter = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!acceptsFiles(event)) return;
    if (isLocalFileMatchTarget(event.target)) {
      dragDepth.current = 0;
      setDragging(false);
      return;
    }
    event.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  }, []);
  const onDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!acceptsFiles(event) || isLocalFileMatchTarget(event.target)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }, []);
  const onDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!dragDepth.current) return;
    if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) dragDepth.current = 0;
    else dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (!dragDepth.current) setDragging(false);
  }, []);

  const onDrop = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!acceptsFiles(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    // The matching window owns its input folders independently of the active Bridge folder.
    if (isLocalFileMatchTarget(event.target)) return;
    setRecentOpen(false);
    const attempt = ++openAttempt.current;
    const generation = getFolderLoadGeneration();
    const items = (Array.from(event.dataTransfer.items) as DropFileSystemItem[]).filter(({ kind }) => kind === "file");
    if (!items.length || items.some((item) => typeof item.getAsFileSystemHandle !== "function")) {
      setDropMessage(UNSUPPORTED_DROP);
      return;
    }
    setDropMessage("");
    // The browser only grants access to the handles during the drop event.
    const reads = items.map((item) => {
      try {
        return item.getAsFileSystemHandle!();
      } catch (error) {
        return Promise.reject(error);
      }
    });
    void Promise.allSettled(reads).then(async (results) => {
      if (openAttempt.current !== attempt || getFolderLoadGeneration() !== generation) return;
      const directories: FileSystemDirectoryHandle[] = [];
      const files: FileSystemFileHandle[] = [];
      for (const result of results) {
        if (result.status !== "fulfilled" || !result.value) continue;
        if (result.value.kind === "directory") directories.push(result.value as FileSystemDirectoryHandle);
        else files.push(result.value as FileSystemFileHandle);
      }
      if (directories.length) {
        const trails = directories.map((handle) => [{ name: handle.name, handle }]);
        const read = loadDirectory(directories[0], trails[0]);
        if (trails.length > 1) {
          void rememberBridgeRecentFolders(trails).catch(() => setDropMessage("함께 놓은 폴더를 최근 목록에 저장하지 못했습니다."));
        }
        await read;
      } else if (files.length) await loadDroppedFiles(files);
      else setDropMessage("놓은 파일 또는 폴더를 읽지 못했습니다. 다시 끌어다 놓거나 [폴더 열기]를 사용하세요.");
    }).catch((error: unknown) => {
      if (attempt !== openAttempt.current) return;
      console.warn("[olivia-bridge] Failed to open dropped folder", error);
      setDropMessage("놓은 폴더를 읽지 못했습니다. 연결을 확인하고 다시 시도해 주세요.");
    });
  }, [getFolderLoadGeneration, loadDirectory, loadDroppedFiles]);

  return {
    dragEvents: { onDragEnter, onDragOver, onDragLeave, onDrop },
    dragging,
    dropMessage,
    recentFolders: {
      recents, unavailable, open: recentOpen, loading: recentLoading, error: recentError,
      toggle: toggleRecents, retry: refreshRecents, openRecent, refind,
      close: () => setRecentOpen(false),
    },
  };
}

export type BridgeRecentFoldersControl = ReturnType<typeof useOliviaBridgeLocalOpen>["recentFolders"];
