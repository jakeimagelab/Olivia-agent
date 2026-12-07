"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  BRIDGE_NAS_LOCAL_NOTICE, BRIDGE_NAS_MAPPING_LIMIT, BRIDGE_NAS_RECENT_LIMIT, BRIDGE_NAS_SEARCH_MS,
  readBridgeNasFolderSignature, resolveBridgeNasFindResult, verifyBridgeNasPhotoSource, type BridgeNasCandidate,
} from "@/lib/photo-bridge/nasFolderLink";
import {
  findBridgeNasFolderLink, readBridgeNasFolderLinks, rememberBridgeNasFolderLink,
  type BridgeFolderTrailItem, type BridgeNasFolderLink,
} from "@/lib/photo-bridge/recentFolder";
import { normalizeRemoteNasRelativePath, parentRemoteNasPath } from "@/lib/remote-nas/path";
import { remoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";

const RECENT_NAS_KEY = "olivia-bridge-recent-nas-folders";

type LinkStatus =
  | { status: "searching" }
  | { status: "linked"; selection: RemoteNasSelection; note?: string }
  | { status: "choose"; candidates: BridgeNasCandidate[] }
  | { status: "missing"; detail?: string; nearbyPath?: string };

function readRecentNasFolders(): string[] {
  try {
    const paths: unknown = JSON.parse(localStorage.getItem(RECENT_NAS_KEY) ?? "[]");
    if (Array.isArray(paths)) return paths.filter((entry): entry is string => typeof entry === "string" && Boolean(entry)).slice(0, BRIDGE_NAS_RECENT_LIMIT);
  } catch {
    // A blocked browser store does not prevent searching the configured photo roots.
  }
  return [];
}

export function rememberBridgeRecentNasFolder(selection: RemoteNasSelection): void {
  try {
    const path = normalizeRemoteNasRelativePath(selection.path);
    if (!path) return;
    const recents = [path, ...readRecentNasFolders().filter((entry) => entry !== path)].slice(0, BRIDGE_NAS_RECENT_LIMIT);
    localStorage.setItem(RECENT_NAS_KEY, JSON.stringify(recents));
  } catch {
    // The worker can still find folders under its configured roots.
  }
}

async function* readLocalEntries(directory: FileSystemDirectoryHandle) {
  const entries = (directory as FileSystemDirectoryHandle & { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries();
  for await (const [name, handle] of entries) {
    yield { name, directory: handle.kind === "directory" ? handle as FileSystemDirectoryHandle : undefined, file: handle.kind === "file" };
  }
}

async function findLocalFolderOnNas(
  directory: FileSystemDirectoryHandle,
  trail: readonly BridgeFolderTrailItem[],
  signal: AbortSignal,
  previousPath?: string,
) {
  const deadline = Date.now() + BRIDGE_NAS_SEARCH_MS;
  const signature = await readBridgeNasFolderSignature(directory, readLocalEntries, () => !signal.aborted && Date.now() < deadline);
  signal.throwIfAborted();
  const recentPaths = readRecentNasFolders();
  if (previousPath) recentPaths.unshift(previousPath);
  return remoteWorkerNasDataSource.lookupBridgeFolder({
    mode: "find", trail: trail.slice(-3).map((entry) => entry.name), signature,
    recentPaths: [...new Set(recentPaths)].slice(0, BRIDGE_NAS_RECENT_LIMIT),
  }, signal);
}

export function useOliviaBridgeNasLink({ trail, folderId, workerOnline, listReady }: {
  trail: readonly BridgeFolderTrailItem[];
  folderId: string | undefined;
  workerOnline: boolean | null;
  listReady: boolean;
}) {
  const directory = folderId ? trail.at(-1)?.handle : undefined;
  const [result, setResult] = useState<{ directory: FileSystemDirectoryHandle; link: LinkStatus }>();
  const [dismissedFolderId, setDismissedFolderId] = useState<string>();
  const [pickerFolderId, setPickerFolderId] = useState<string>();
  const search = useRef<AbortController | null>(null);
  const mapping = useRef<AbortController | null>(null);
  const inSession = useRef<BridgeNasFolderLink[]>([]);

  const rememberLink = useCallback((link: BridgeNasFolderLink) => {
    inSession.current = [link, ...inSession.current.filter((entry) => entry.directory !== link.directory)].slice(0, 30);
    rememberBridgeRecentNasFolder(link.selection);
    return rememberBridgeNasFolderLink(link);
  }, []);

  useEffect(() => {
    if (!directory || !folderId) return;
    const controller = new AbortController();
    search.current = controller;
    const publish = (link: LinkStatus) => {
      if (!controller.signal.aborted) setResult({ directory, link });
    };
    const connect = async () => {
      const remembered = await readBridgeNasFolderLinks().catch(() => []);
      if (controller.signal.aborted) return;
      const existing = await findBridgeNasFolderLink(directory, [...inSession.current, ...remembered]);
      if (controller.signal.aborted) return;
      if (existing && !existing.childNames.length) {
        publish({ status: "linked", selection: existing.selection });
        return;
      }
      if (workerOnline !== true) {
        publish({ status: "missing", detail: workerOnline === false ? "Mac Studio가 꺼져 있어요." : "Mac Studio 연결 상태를 확인하고 있어요." });
        return;
      }
      if (!listReady) return;
      publish({ status: "searching" });
      if (existing) {
        try {
          const mapped = await remoteWorkerNasDataSource.lookupBridgeFolder({ mode: "map", basePath: existing.selection.path, childNames: existing.childNames, photoPaths: [] }, controller.signal);
          publish({ status: "linked", selection: mapped.selection });
          return;
        } catch {
          if (controller.signal.aborted) return;
        }
      }
      const found = await findLocalFolderOnNas(directory, trail, controller.signal);
      if (controller.signal.aborted) return;
      const decision = resolveBridgeNasFindResult(found);
      if (decision === "linked") {
        const selection = found.candidates[0].selection;
        void rememberLink({ directory, selection }).catch(() => undefined);
        publish({ status: "linked", selection });
      } else if (decision === "choose") {
        publish({ status: "choose", candidates: found.candidates.filter(({ match }) => match !== "different") });
      } else {
        publish({ status: "missing", detail: found.complete ? undefined : "NAS 자동 검색 범위 안에서 같은 폴더를 확인하지 못했습니다.", nearbyPath: found.nearbyPath });
      }
    };
    const start = () => { void connect().catch((error: unknown) => publish({ status: "missing", detail: error instanceof Error ? error.message : undefined })); };
    const idle = typeof window.requestIdleCallback === "function";
    const timer = idle ? window.requestIdleCallback(start, { timeout: 1000 }) : window.setTimeout(start, 250);
    return () => {
      if (idle) window.cancelIdleCallback(timer);
      else window.clearTimeout(timer);
      controller.abort();
      mapping.current?.abort();
    };
  }, [directory, folderId, listReady, rememberLink, trail, workerOnline]);

  const link = result?.directory === directory ? result?.link : undefined;
  const selection = link?.status === "linked" ? link.selection : undefined;
  const dismissCandidates = useCallback(() => setDismissedFolderId(folderId), [folderId]);
  const closePicker = useCallback(() => setPickerFolderId(undefined), []);
  const openPicker = useCallback(() => {
    setDismissedFolderId(folderId);
    setPickerFolderId(folderId);
  }, [folderId]);
  const select = useCallback((selected: RemoteNasSelection) => {
    if (!directory || !folderId) return;
    search.current?.abort();
    mapping.current?.abort();
    const link = { directory, selection: selected };
    setResult({ directory, link: { status: "searching" } });
    setDismissedFolderId(folderId);
    closePicker();
    const showLink = (note?: string) => {
      setResult((current) => current?.directory === directory ? { directory, link: { status: "linked", selection: selected, note } } : current);
    };
    void rememberLink(link).then(
      () => showLink(),
      () => showLink("이 브라우저에 NAS 연결을 저장하지 못했습니다."),
    );
  }, [closePicker, directory, folderId, rememberLink]);

  const verify = useCallback(async (photoPaths: string[], useParent = false) => {
    if (!selection || !directory) throw new Error(BRIDGE_NAS_LOCAL_NOTICE);
    if (photoPaths.length > BRIDGE_NAS_MAPPING_LIMIT) throw new Error(`한 번에 ${BRIDGE_NAS_MAPPING_LIMIT.toLocaleString("ko-KR")}장까지 NAS 경로를 확인할 수 있습니다.`);
    mapping.current?.abort();
    const controller = new AbortController();
    mapping.current = controller;
    try {
      const { folder, source } = await verifyBridgeNasPhotoSource(selection, (candidate) => {
        const basePath = useParent ? parentRemoteNasPath(candidate.path) : candidate.path;
        if (!basePath) throw new Error(`NAS 연결 폴더에서 선택한 사진 ${photoPaths.length.toLocaleString("ko-KR")}장의 기준 폴더를 찾지 못했습니다.`);
        return remoteWorkerNasDataSource.lookupBridgeFolder({ mode: "map", basePath, childNames: [], photoPaths }, controller.signal);
      }, () => findLocalFolderOnNas(directory, trail, controller.signal, selection.path));
      controller.signal.throwIfAborted();
      if (folder.path !== selection.path) {
        setResult({ directory, link: { status: "linked", selection: folder } });
        void rememberLink({ directory, selection: folder }).catch(() => {
          setResult((current) => current?.directory === directory && current.link.status === "linked" && current.link.selection.path === folder.path
            ? { directory, link: { ...current.link, note: "이 브라우저에 NAS 연결을 저장하지 못했습니다." } }
            : current);
        });
      }
      return source;
    } finally {
      if (mapping.current === controller) mapping.current = null;
    }
  }, [directory, rememberLink, selection, trail]);

  const pickerOpen = Boolean(folderId && pickerFolderId === folderId);
  const nearbyPath = link?.status === "choose" ? parentRemoteNasPath(link.candidates[0].selection.path) : link?.status === "missing" ? link.nearbyPath : undefined;
  const nearestPath = pickerOpen ? nearbyPath || readRecentNasFolders().find((path) => /^root-\d+(?:\/|$)/u.test(path)) : undefined;
  return {
    link,
    selection,
    select,
    verify,
    openPicker,
    closePicker,
    pickerOpen,
    pickerPath: nearestPath && /^root-\d+(?:\/|$)/u.test(nearestPath) ? nearestPath : undefined,
    candidates: link?.status === "choose" && dismissedFolderId !== folderId ? link.candidates : null,
    reopenCandidates: () => setDismissedFolderId(undefined),
    dismissCandidates,
  };
}
