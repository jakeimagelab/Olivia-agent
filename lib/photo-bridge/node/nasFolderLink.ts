import type { Dirent } from "node:fs";
import { opendir, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { getPersonSelectRoots, resolvePhotoWorkPath } from "@/lib/person-select/sourceRoots";
import { REMOTE_NAS_ROOT_NAME, type RemoteNasSelection } from "@/lib/remote-nas/types";
import {
  BRIDGE_NAS_SEARCH_DEPTH, BRIDGE_NAS_SEARCH_FOLDERS, BRIDGE_NAS_SEARCH_MS,
  bridgeNasPhotoKind, bridgeNasTrailMatches, compareBridgeNasSignatures, isBridgeNasVisibleName,
  normalizeBridgeNasLinkRequest, readBridgeNasFolderSignature,
  type BridgeNasCandidate, type BridgeNasFindRequest, type BridgeNasFindResult,
  type BridgeNasMapRequest, type BridgeNasMapResult,
} from "../nasFolderLink";

const MULTI_ROOT_NAME = "PERSON_SELECT_ROOTS";
const RECENT_SEARCH_FOLDERS = 40;
const RECENT_SEARCH_DEPTH = 2;
const CANDIDATE_LIMIT = 20;

type SearchRoot = { canonical: string; prefix: string; label: string };
type SearchFolder = { root: SearchRoot; absolutePath: string; names: string[]; depth: number };

async function* listSignatureEntries(directory: string) {
  const entries = await opendir(directory);
  for await (const entry of entries) {
    yield { name: entry.name, directory: entry.isDirectory() ? path.join(directory, entry.name) : undefined, file: entry.isFile() };
  }
}

async function getSearchRoots(): Promise<SearchRoot[]> {
  const sourceRoot = process.env.SOURCE_ROOT?.trim() || process.env.OLIVIA_PHOTO_SOURCE_ROOT?.trim();
  const configured = getPersonSelectRoots().map((root) => ({ path: root.path, prefix: root.id as string, label: root.label }));
  if (sourceRoot) configured.push({ path: sourceRoot, prefix: "", label: REMOTE_NAS_ROOT_NAME });
  const roots = await Promise.all(configured.map(async (root): Promise<SearchRoot | null> => {
    try {
      const canonical = root.prefix ? (await resolvePhotoWorkPath(root.prefix)).canonicalPath : await realpath(root.path);
      return { canonical, prefix: root.prefix, label: root.label };
    } catch {
      return null;
    }
  }));
  return roots.filter((root): root is SearchRoot => root !== null);
}

function selectionFor(folder: SearchFolder): RemoteNasSelection {
  return {
    path: [folder.root.prefix, ...folder.names].filter(Boolean).join("/"),
    displayPath: [folder.root.label, ...folder.names].join(" / ").normalize("NFC"),
    rootName: folder.root.prefix ? MULTI_ROOT_NAME : REMOTE_NAS_ROOT_NAME,
  };
}

async function recentSearchFolders(roots: SearchRoot[], recentPaths: string[]): Promise<SearchFolder[]> {
  const batches = await Promise.all(recentPaths.map(async (remotePath) => {
    const [prefix, ...segments] = remotePath.split("/");
    const requestedRoot = roots.find((entry) => entry.prefix === prefix) ?? roots.find((entry) => entry.prefix === "");
    if (!requestedRoot) return [];
    const names = requestedRoot.prefix ? segments : [prefix, ...segments];
    const folder = await resolvePhotoWorkPath(remotePath).catch(() => null);
    if (!folder || folder.rootPath !== requestedRoot.canonical) return [];
    const root = roots.find((entry) => entry.canonical === requestedRoot.canonical) ?? requestedRoot;
    const canonicalNames = path.relative(root.canonical, folder.canonicalPath).split(path.sep).filter(Boolean);
    if (canonicalNames.length !== names.length) return [];
    return [canonicalNames, canonicalNames.slice(0, -1)].filter((parts) => parts.length > 0).map((parts) => ({
      root, names: parts, absolutePath: path.join(root.canonical, ...parts), depth: 0,
    }));
  }));
  return batches.flat();
}

async function findFolders(request: BridgeNasFindRequest): Promise<BridgeNasFindResult> {
  const candidates: BridgeNasCandidate[] = [];
  const deadline = Date.now() + BRIDGE_NAS_SEARCH_MS;
  let complete = true;
  let stopped = false;
  let nearbyPath: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const canContinue = () => !stopped && Date.now() < deadline;
  const searched = new Set<string>();
  const listed = new Map<string, string[]>();

  const search = async (queue: SearchFolder[], maxDepth: number, maxFolders: number, general: boolean) => {
    const expanded = new Map<string, number>();
    for (const folder of queue) {
      if (!canContinue() || candidates.length >= CANDIDATE_LIMIT) { complete = false; return; }
      const remoteTrail = [folder.root.label, ...folder.names];
      if (!nearbyPath && folder.root.prefix && bridgeNasTrailMatches(request.trail.slice(0, -1), remoteTrail)) nearbyPath = selectionFor(folder).path;
      if (selectionFor(folder).path && !searched.has(folder.absolutePath) && bridgeNasTrailMatches(request.trail, remoteTrail)) {
        searched.add(folder.absolutePath);
        const candidate: BridgeNasCandidate = { selection: selectionFor(folder), match: "unverified" };
        candidates.push(candidate);
        if (request.signature.complete) {
          const signature = await readBridgeNasFolderSignature(folder.absolutePath, listSignatureEntries, canContinue);
          if (!canContinue()) { complete = false; return; }
          candidate.match = compareBridgeNasSignatures(request.signature, signature);
        }
      }
      if (folder.depth >= maxDepth || (expanded.get(folder.absolutePath) ?? Infinity) <= folder.depth) continue;
      expanded.set(folder.absolutePath, folder.depth);
      try {
        let children = listed.get(folder.absolutePath);
        if (!children) {
          if (listed.size >= maxFolders) { if (general) complete = false; return; }
          const entries = await readdir(folder.absolutePath, { withFileTypes: true });
          if (!canContinue()) { complete = false; return; }
          children = entries.filter((entry) => entry.isDirectory() && isBridgeNasVisibleName(entry.name)).map((entry) => entry.name);
          listed.set(folder.absolutePath, children);
        }
        for (const name of children) {
          if (folder.depth + 1 === maxDepth && name.normalize("NFC") !== request.trail.at(-1)?.normalize("NFC")) continue;
          queue.push({ root: folder.root, absolutePath: path.join(folder.absolutePath, name), names: [...folder.names, name], depth: folder.depth + 1 });
        }
      } catch {
        complete = false;
      }
    }
  };

  const work = async (): Promise<BridgeNasFindResult> => {
    const roots = await getSearchRoots();
    const recent = await recentSearchFolders(roots, request.recentPaths);
    await search(recent, RECENT_SEARCH_DEPTH, RECENT_SEARCH_FOLDERS, false);
    await search(roots.filter((root) => root.prefix).map((root) => ({ root, absolutePath: root.canonical, names: [], depth: 0 })), BRIDGE_NAS_SEARCH_DEPTH, BRIDGE_NAS_SEARCH_FOLDERS, true);
    return { mode: "find", candidates, complete: complete && canContinue(), nearbyPath };
  };

  try {
    const timeout = new Promise<BridgeNasFindResult>((resolve) => {
      timer = setTimeout(() => {
        stopped = true;
        resolve({ mode: "find", candidates: [...candidates], complete: false, nearbyPath });
      }, BRIDGE_NAS_SEARCH_MS);
    });
    return await Promise.race([work(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Matches each path segment using NFC while returning the NAS spelling for actual I/O. */
export async function mapBridgeNasPhotos(request: BridgeNasMapRequest): Promise<BridgeNasMapResult> {
  const resolved = await resolvePhotoWorkPath(request.basePath).catch((error: unknown) => {
    if (!request.photoPaths.length) throw error;
    throw new Error(`연결한 NAS 폴더를 열 수 없어 선택한 사진 ${request.photoPaths.length.toLocaleString("ko-KR")}장의 경로를 확인하지 못했습니다.`);
  });
  const directories = new Map<string, Promise<Map<string, Dirent | null>>>();
  const entriesFor = (folder: string) => {
    const cached = directories.get(folder);
    if (cached) return cached;
    const listing = readdir(folder, { withFileTypes: true }).then((entries) => {
      const names = new Map<string, Dirent | null>();
      for (const entry of entries) {
        if (!isBridgeNasVisibleName(entry.name)) continue;
        const name = entry.name.normalize("NFC");
        names.set(name, names.has(name) ? null : entry);
      }
      return names;
    });
    directories.set(folder, listing);
    return listing;
  };
  const readFolder = async (folder: string, names: string[]) => {
    const actualNames: string[] = [];
    for (const name of names) {
      const entry = (await entriesFor(folder)).get(name.normalize("NFC"));
      if (!entry?.isDirectory()) return null;
      actualNames.push(entry.name);
      folder = path.join(folder, entry.name);
    }
    return { folder, actualNames };
  };

  const child = await readFolder(resolved.canonicalPath, request.childNames);
  if (!child) throw new Error("연결한 NAS 폴더에서 같은 하위 폴더를 찾지 못했습니다.");
  const remotePath = [request.basePath, ...child.actualNames].join("/");
  const actualByRequested = new Map<string, Promise<string | null>>();
  const photoPaths = await Promise.all(request.photoPaths.map((relativePath) => {
    const key = relativePath.normalize("NFC");
    const cached = actualByRequested.get(key);
    if (cached) return cached;
    const lookup = (async () => {
      const names = key.split("/");
      const fileName = names.pop() ?? "";
      if (bridgeNasPhotoKind(fileName) !== "jpg") return null;
      const parent = await readFolder(child.folder, names);
      if (!parent) return null;
      const entry = (await entriesFor(parent.folder)).get(fileName);
      return entry?.isFile() ? [...parent.actualNames, entry.name].join("/") : null;
    })().catch(() => null);
    actualByRequested.set(key, lookup);
    return lookup;
  }));
  return {
    mode: "map",
    selection: {
      path: remotePath,
      displayPath: [resolved.displayPath, ...child.actualNames].join(" / ").normalize("NFC"),
      rootName: /^root-\d+(?:\/|$)/.test(remotePath) ? MULTI_ROOT_NAME : REMOTE_NAS_ROOT_NAME,
    },
    photoPaths,
  };
}

export async function lookupBridgeNasFolder(value: unknown): Promise<BridgeNasFindResult | BridgeNasMapResult> {
  const request = normalizeBridgeNasLinkRequest(value);
  return request.mode === "find" ? findFolders(request) : mapBridgeNasPhotos(request);
}
