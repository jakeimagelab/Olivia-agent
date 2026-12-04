import { CAMERA_JPG_EXTENSIONS, isHiddenSystemFile, RAW_PHOTO_EXTENSIONS } from "@/lib/photo/extensions";
import { normalizeRemoteNasRelativePath, validateRemoteNasEntryName } from "@/lib/remote-nas/path";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";

export const BRIDGE_NAS_SEARCH_MS = 5_000;
export const BRIDGE_NAS_SEARCH_DEPTH = 5;
export const BRIDGE_NAS_SEARCH_FOLDERS = 160;
export const BRIDGE_NAS_RECENT_LIMIT = 6;
export const BRIDGE_NAS_MAPPING_LIMIT = 10_000;
export const BRIDGE_NAS_RETOUCH_LIMIT = 5_000;
const SIGNATURE_FOLDER_LIMIT = 512;
const SIGNATURE_FILE_LIMIT = 50_000;
const SAMPLE_LIMIT = 50;

export type BridgeNasFolderSignature = {
  folders: string[];
  jpgCount: number;
  rawCount: number;
  sample: string[];
  complete: boolean;
};

export type BridgeNasCandidate = {
  selection: RemoteNasSelection;
  match: "exact" | "different" | "unverified";
};

export type BridgeNasFindRequest = {
  mode: "find";
  trail: string[];
  signature: BridgeNasFolderSignature;
  recentPaths: string[];
};

export type BridgeNasMapRequest = {
  mode: "map";
  basePath: string;
  childNames: string[];
  photoPaths: string[];
};

export type BridgeNasLinkRequest = BridgeNasFindRequest | BridgeNasMapRequest;
export type BridgeNasFindResult = { mode: "find"; candidates: BridgeNasCandidate[]; complete: boolean; nearbyPath?: string };
export type BridgeNasMapResult = { mode: "map"; selection: RemoteNasSelection; photoPaths: Array<string | null> };
export type BridgeNasToolSource = { selection: RemoteNasSelection; photoPaths: string[] };

export const BRIDGE_NAS_LOCAL_NOTICE = "브릿지에서 연 로컬 폴더는 Mac Studio 경로를 알 수 없어요. NAS에서 같은 폴더를 선택하세요.";

export function isBridgeNasVisibleName(name: string): boolean {
  return !isHiddenSystemFile(name) && !["@eadir", "#recycle"].includes(name.toLowerCase());
}

export function bridgeNasPhotoKind(name: string): "jpg" | "raw" | null {
  if (!isBridgeNasVisibleName(name)) return null;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const extension = name.slice(dot + 1).toLowerCase();
  if (CAMERA_JPG_EXTENSIONS.has(extension)) return "jpg";
  if (RAW_PHOTO_EXTENSIONS.has(extension)) return "raw";
  return null;
}

type FolderEntry<Folder> = { name: string; directory?: Folder; file?: boolean };

/** 파일 내용을 열지 않고, 서로 다른 열거 순서에서도 같은 지문을 만든다. */
export async function readBridgeNasFolderSignature<Folder>(
  root: Folder,
  readEntries: (folder: Folder) => AsyncIterable<FolderEntry<Folder>>,
  canContinue: () => boolean,
): Promise<BridgeNasFolderSignature> {
  const folders: string[] = [];
  const jpgs: string[] = [];
  const raws: string[] = [];
  const pending = [{ directory: root, relativePath: "", depth: 0 }];
  let complete = true;
  scan: for (const { directory, relativePath, depth } of pending) {
    if (!canContinue()) { complete = false; break; }
    try {
      for await (const entry of readEntries(directory)) {
        if (!canContinue()) { complete = false; break scan; }
        if (!isBridgeNasVisibleName(entry.name)) continue;
        const name = entry.name.normalize("NFC");
        const entryPath = relativePath ? `${relativePath}/${name}` : name;
        if (entry.directory !== undefined) {
          if (folders.length >= SIGNATURE_FOLDER_LIMIT) { complete = false; break scan; }
          folders.push(entryPath);
          if (depth >= BRIDGE_NAS_SEARCH_DEPTH) complete = false;
          else pending.push({ directory: entry.directory, relativePath: entryPath, depth: depth + 1 });
        } else if (entry.file) {
          const kind = bridgeNasPhotoKind(name);
          if (!kind) continue;
          if (jpgs.length + raws.length >= SIGNATURE_FILE_LIMIT) { complete = false; break scan; }
          (kind === "jpg" ? jpgs : raws).push(entryPath);
        }
      }
    } catch {
      complete = false;
    }
  }
  const rawSampleSize = Math.min(raws.length, Math.max(SAMPLE_LIMIT / 2, SAMPLE_LIMIT - jpgs.length));
  return {
    folders: folders.sort(),
    jpgCount: jpgs.length,
    rawCount: raws.length,
    sample: [...jpgs.sort().slice(0, SAMPLE_LIMIT - rawSampleSize), ...raws.sort().slice(0, rawSampleSize)].sort(),
    complete,
  };
}

function sameNames(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((name, index) => name.normalize("NFC") === right[index].normalize("NFC"));
}

export function bridgeNasTrailMatches(localTrail: readonly string[], remoteTrail: readonly string[]): boolean {
  const tail = localTrail.slice(-3);
  return tail.length > 0 && sameNames(tail, remoteTrail.slice(-tail.length));
}

export function compareBridgeNasSignatures(local: BridgeNasFolderSignature, remote: BridgeNasFolderSignature): BridgeNasCandidate["match"] {
  if (!local.complete || !remote.complete || local.jpgCount + local.rawCount === 0) return "unverified";
  return local.jpgCount === remote.jpgCount && local.rawCount === remote.rawCount
    && sameNames(local.folders, remote.folders) && sameNames(local.sample, remote.sample) ? "exact" : "different";
}

export function resolveBridgeNasFindResult(result: BridgeNasFindResult): "linked" | "choose" | "missing" {
  if (!result.candidates.some(({ match }) => match !== "different")) return "missing";
  return result.complete && result.candidates.length === 1 && result.candidates[0].match === "exact" ? "linked" : "choose";
}

export function requireMappedBridgeNasPhotos(result: BridgeNasMapResult): BridgeNasToolSource {
  const photoPaths = result.photoPaths.filter((file): file is string => file !== null);
  const missing = result.photoPaths.length - photoPaths.length;
  if (missing) throw new Error(`NAS 연결 폴더에서 선택한 사진 ${missing.toLocaleString("ko-KR")}장의 상대경로를 찾지 못했습니다.`);
  return { selection: result.selection, photoPaths };
}

export async function verifyBridgeNasPhotoSource(
  folder: RemoteNasSelection,
  mapPhotos: (selection: RemoteNasSelection) => Promise<BridgeNasMapResult>,
  findFolder: () => Promise<BridgeNasFindResult>,
): Promise<{ folder: RemoteNasSelection; source: BridgeNasToolSource }> {
  const mapped = await mapPhotos(folder);
  if (!mapped.photoPaths.includes(null)) return { folder, source: requireMappedBridgeNasPhotos(mapped) };

  const found = await findFolder().catch(() => null);
  if (found) {
    const candidates = found.candidates.filter(({ match }) => match !== "different");
    if (resolveBridgeNasFindResult({ ...found, candidates }) === "linked" && isSameShootJpgFolder(folder, candidates[0].selection)) {
      const selection = candidates[0].selection;
      const corrected = await mapPhotos(selection).catch(() => null);
      if (corrected && !corrected.photoPaths.includes(null)) return { folder: selection, source: requireMappedBridgeNasPhotos(corrected) };
    }
  }

  return { folder, source: requireMappedBridgeNasPhotos(mapped) };
}

export function linkedNasRawSearchFolder(selection: RemoteNasSelection): RemoteNasSelection {
  const parts = selection.path.split("/");
  const jpgIndex = parts.findLastIndex((part) => part.normalize("NFC") === "JPG전체");
  // JPG전체 또는 그 바로 아래 씬을 열었으면, 같은 촬영 폴더의 RAW 하위 폴더까지 검색한다.
  const storageRoot = /^root-\d+$/u.test(parts[0]) ? 1 : 0;
  if (jpgIndex <= storageRoot || parts.length - jpgIndex > 2) return selection;
  const remove = parts.length - jpgIndex;
  return {
    ...selection,
    path: parts.slice(0, -remove).join("/"),
    displayPath: selection.displayPath.split("/").slice(0, -remove).map((part) => part.trim()).join(" / "),
  };
}

function isSameShootJpgFolder(current: RemoteNasSelection, candidate: RemoteNasSelection): boolean {
  const currentPath = current.path.normalize("NFC");
  const candidatePath = candidate.path.normalize("NFC");
  if (candidatePath === currentPath || /^root-\d+$/u.test(currentPath)) return false;
  if (candidatePath.startsWith(`${currentPath}/`)) return true;

  const shootPath = linkedNasRawSearchFolder(candidate).path.normalize("NFC");
  return shootPath !== candidatePath && (currentPath === shootPath || currentPath.startsWith(`${shootPath}/`));
}

function pathList(value: unknown, limit: number, normalize: (name: string) => string): string[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error("NAS 연결 경로 목록이 올바르지 않습니다.");
  return value.map((name) => {
    if (typeof name !== "string" || !name || name.length > 2_048) throw new Error("NAS 연결 경로가 올바르지 않습니다.");
    return normalize(name);
  });
}

export function normalizeBridgeNasPhotoPaths(value: unknown, limit = BRIDGE_NAS_MAPPING_LIMIT): string[] {
  const paths = pathList(value, limit, normalizeRemoteNasRelativePath);
  if (!paths.length || paths.some((file) => bridgeNasPhotoKind(file.split("/").at(-1) ?? "") !== "jpg")) {
    throw new Error("연결한 NAS 폴더에서 작업할 JPG 경로를 지정해 주세요.");
  }
  if (new Set(paths.map((file) => file.normalize("NFC"))).size !== paths.length) throw new Error("NAS 연결 대상에 같은 상대경로의 JPG가 있습니다.");
  return paths;
}

function photoCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > SIGNATURE_FILE_LIMIT) {
    throw new Error("NAS 연결 사진 개수가 올바르지 않습니다.");
  }
  return value;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("NAS 연결 요청이 올바르지 않습니다.");
  return value as Record<string, unknown>;
}

export function normalizeBridgeNasLinkRequest(value: unknown): BridgeNasLinkRequest {
  const body = record(value);
  if (body.mode === "find") {
    const signature = record(body.signature);
    const trail = pathList(body.trail, 3, validateRemoteNasEntryName);
    if (!trail.length) throw new Error("비교할 로컬 폴더 이름이 없습니다.");
    return {
      mode: "find",
      trail,
      signature: {
        folders: pathList(signature.folders, SIGNATURE_FOLDER_LIMIT, normalizeRemoteNasRelativePath),
        jpgCount: photoCount(signature.jpgCount),
        rawCount: photoCount(signature.rawCount),
        sample: pathList(signature.sample, SAMPLE_LIMIT, normalizeRemoteNasRelativePath),
        complete: signature.complete === true,
      },
      recentPaths: pathList(body.recentPaths, BRIDGE_NAS_RECENT_LIMIT, normalizeRemoteNasRelativePath),
    };
  }
  if (body.mode === "map" && typeof body.basePath === "string" && body.basePath && body.basePath.length <= 2_048) {
    return {
      mode: "map",
      basePath: normalizeRemoteNasRelativePath(body.basePath),
      childNames: pathList(body.childNames, 64, validateRemoteNasEntryName),
      photoPaths: pathList(body.photoPaths, BRIDGE_NAS_MAPPING_LIMIT, normalizeRemoteNasRelativePath),
    };
  }
  throw new Error("NAS 연결 요청이 올바르지 않습니다.");
}
