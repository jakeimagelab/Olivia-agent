import type { Dirent } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { getPersonSelectRoots, resolvePhotoWorkPath } from "@/lib/person-select/sourceRoots";
import { normalizeRemoteNasRelativePath } from "@/lib/remote-nas/path";
import { REMOTE_NAS_ROOT_NAME, type RemoteNasSelection } from "@/lib/remote-nas/types";
import {
  BRIDGE_NAS_RECENT_LIMIT, BRIDGE_NAS_SEARCH_DEPTH, BRIDGE_NAS_SEARCH_FOLDERS, BRIDGE_NAS_SEARCH_MS,
  bridgeNasPhotoKind, bridgeNasTrailMatches, compareBridgeNasSignatures, isBridgeNasVisibleName,
  normalizeBridgeNasLinkRequest, readBridgeNasFolderSignature,
  type BridgeNasCandidate, type BridgeNasFindRequest, type BridgeNasFindResult,
  type BridgeNasMapRequest, type BridgeNasMapResult,
} from "../nasFolderLink";

const MULTI_ROOT_NAME = "PERSON_SELECT_ROOTS";
const RECENT_SEARCH_FOLDERS = 40;
const RECENT_SEARCH_DEPTH = 2;
const CANDIDATE_LIMIT = 20;
const DIRECTORY_CONCURRENCY = 8;
const SIGNATURE_CONCURRENCY = 4;

type SearchRoot = { canonical: string; prefix: string; label: string };
type SearchFolder = { root: SearchRoot; absolutePath: string; names: string[]; depth: number };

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
  const candidates = new Map<string, BridgeNasCandidate>();
  const verified = new Set<string>();
  const nearbyFolders = new Set<string>();
  const discoveryReads = new Map<string, Promise<string[]>>();
  const signatureReads = new Map<string, Promise<Dirent[]>>();
  const deadline = Date.now() + BRIDGE_NAS_SEARCH_MS;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const canContinue = () => !stopped && Date.now() < deadline;
  const directFolders = (entries: Dirent[]) => entries.filter((entry) => entry.isDirectory() && isBridgeNasVisibleName(entry.name));
  const trailFor = (folder: SearchFolder) => [folder.root.label, ...folder.names];

  const readSignatureDirectory = (directory: string) => {
    const cached = signatureReads.get(directory);
    if (cached) return cached;
    const listing = readdir(directory, { withFileTypes: true });
    signatureReads.set(directory, listing);
    return listing;
  };

  function canMatchBelow(remoteTrail: string[], remainingDepth: number): boolean {
    if (remainingDepth >= request.trail.length) return true;
    for (let distance = 1; distance <= remainingDepth; distance += 1) {
      if (bridgeNasTrailMatches(request.trail.slice(0, -distance), remoteTrail)) return true;
    }
    return false;
  }

  const search = async (seeds: SearchFolder[], maxDepth: number, maxFolders: number): Promise<boolean> => {
    const queue = [...seeds];
    const expanded = new Map<string, number>();
    let complete = true;

    const visit = async (folder: SearchFolder): Promise<SearchFolder[]> => {
      const remoteTrail = trailFor(folder);
      if (folder.root.prefix && bridgeNasTrailMatches(request.trail.slice(0, -1), remoteTrail)) {
        nearbyFolders.add(selectionFor(folder).path);
      }
      if (!candidates.has(folder.absolutePath) && bridgeNasTrailMatches(request.trail, remoteTrail)) {
        const selection = selectionFor(folder);
        if (selection.path) candidates.set(folder.absolutePath, { selection, match: "unverified" });
      }

      const remainingDepth = maxDepth - folder.depth;
      if (remainingDepth <= (expanded.get(folder.absolutePath) ?? 0) || !canMatchBelow(remoteTrail, remainingDepth)) return [];
      expanded.set(folder.absolutePath, remainingDepth);
      let listing = discoveryReads.get(folder.absolutePath);
      if (!listing) {
        if (discoveryReads.size >= maxFolders) {
          complete = false;
          return [];
        }
        const entries = candidates.has(folder.absolutePath) || signatureReads.has(folder.absolutePath)
          ? readSignatureDirectory(folder.absolutePath)
          : readdir(folder.absolutePath, { withFileTypes: true });
        listing = entries.then((result) => directFolders(result).map((entry) => entry.name));
        discoveryReads.set(folder.absolutePath, listing);
      }
      try {
        const names = await listing;
        if (!canContinue()) return [];
        return names.map((name) => ({
          root: folder.root, absolutePath: path.join(folder.absolutePath, name), names: [...folder.names, name], depth: folder.depth + 1,
        }));
      } catch {
        complete = false;
        return [];
      }
    };

    let offset = 0;
    while (offset < queue.length && canContinue()) {
      const batch = queue.slice(offset, offset + DIRECTORY_CONCURRENCY);
      offset += batch.length;
      const children = await Promise.all(batch.map(visit));
      queue.push(...children.flat());
    }
    return complete && canContinue();
  };

  const verifyCandidates = async () => {
    if (!request.signature.complete) return;
    const expectedFolders = request.signature.folders.filter((name) => !name.includes("/")).map((name) => name.normalize("NFC")).sort();
    const pending = [...candidates.entries()].filter(([directory]) => !verified.has(directory));
    const verify = async ([directory, candidate]: [string, BridgeNasCandidate]) => {
      verified.add(directory);
      try {
        // Common leaf names such as JPG전체 occur in many projects. Check the folder
        // names first so a different project never consumes a full photo scan.
        const entries = await readSignatureDirectory(directory);
        const children = directFolders(entries);
        const folders = children.map(({ name }) => name.normalize("NFC")).sort();
        if (folders.length !== expectedFolders.length || folders.some((name, index) => name !== expectedFolders[index])) {
          candidate.match = "different";
          return;
        }
        if (pending.length === 1 && children.length <= DIRECTORY_CONCURRENCY && canContinue()) {
          await Promise.all(children.map(({ name }) => readSignatureDirectory(path.join(directory, name))));
        }
        const signature = await readBridgeNasFolderSignature(directory, async function* (folder) {
          for (const entry of await readSignatureDirectory(folder)) {
            yield { name: entry.name, directory: entry.isDirectory() ? path.join(folder, entry.name) : undefined, file: entry.isFile() };
          }
        }, canContinue);
        candidate.match = compareBridgeNasSignatures(request.signature, signature);
      } catch {
        // Unreadable candidates stay unverified and cannot be linked automatically.
      }
    };
    for (let offset = 0; offset < pending.length && canContinue(); offset += SIGNATURE_CONCURRENCY) {
      await Promise.all(pending.slice(offset, offset + SIGNATURE_CONCURRENCY).map(verify));
    }
  };

  const result = (complete: boolean): BridgeNasFindResult => {
    const priority = { exact: 0, unverified: 1, different: 2 };
    const ordered = [...candidates.values()].sort((left, right) => priority[left.match] - priority[right.match]);
    return {
      mode: "find", candidates: ordered.slice(0, CANDIDATE_LIMIT),
      complete: complete && ordered.length <= CANDIDATE_LIMIT,
      nearbyPath: nearbyFolders.size === 1 ? nearbyFolders.values().next().value : undefined,
    };
  };

  const work = async (): Promise<BridgeNasFindResult> => {
    const roots = await getSearchRoots();
    const workerRecents = (process.env.OLIVIA_BRIDGE_NAS_RECENT_PATHS ?? "").split(/\r?\n/u)
      .map(normalizeRemoteNasRelativePath)
      .filter(Boolean)
      .slice(0, BRIDGE_NAS_RECENT_LIMIT);
    const recent = await recentSearchFolders(roots, [...new Set([...workerRecents, ...request.recentPaths])]);
    // A known matching folder or its immediate parent can be checked without
    // waiting for the surrounding shoot and unrelated recent folders.
    const directRecent = recent.filter((folder) =>
      bridgeNasTrailMatches(request.trail, trailFor(folder))
      || bridgeNasTrailMatches(request.trail.slice(0, -1), trailFor(folder)));
    await search(directRecent, 1, RECENT_SEARCH_FOLDERS);
    await verifyCandidates();
    const recentComplete = await search(recent, RECENT_SEARCH_DEPTH, RECENT_SEARCH_FOLDERS);
    await verifyCandidates();
    const rootFolders = roots.map((root) => ({ root, absolutePath: root.canonical, names: [], depth: 0 }));
    // Check the roots and the immediate project containers first using the known
    // path suffix. Expand farther only when that search hasn't found a verified match.
    const initialDepth = Math.min(BRIDGE_NAS_SEARCH_DEPTH, request.trail.length + 1);
    let rootSearchComplete = await search(rootFolders, initialDepth, BRIDGE_NAS_SEARCH_FOLDERS);
    await verifyCandidates();
    if (rootSearchComplete && canContinue() && ![...candidates.values()].some((candidate) => candidate.match === "exact")) {
      rootSearchComplete = await search(rootFolders, BRIDGE_NAS_SEARCH_DEPTH, BRIDGE_NAS_SEARCH_FOLDERS);
      await verifyCandidates();
    }
    return result(recentComplete && rootSearchComplete && canContinue());
  };

  try {
    const timeout = new Promise<BridgeNasFindResult>((resolve) => {
      timer = setTimeout(() => {
        stopped = true;
        resolve(result(false));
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
