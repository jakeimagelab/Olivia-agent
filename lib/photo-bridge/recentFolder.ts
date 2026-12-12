import type { BridgeFolderScan } from "@/lib/photo-bridge/bridgeFiles";
import type { AdobeBridgeMark } from "@/lib/selectMatch/bridgeMarkTypes";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";
import type { BridgeRawSearchPayload } from "@/lib/selectMatch/bridgeRawCopyTypes";

export type BridgeFolderTrailItem = {
  name: string;
  handle: FileSystemDirectoryHandle;
};

export type BridgeRawFolderCandidate = BridgeFolderTrailItem & {
  /** 현재 폴더는 0, 바로 위는 1, 두 단계 위는 2. */
  distance: 0 | 1 | 2;
};

export type BridgeFolderPermission = "granted" | "prompt" | "denied";

const DATABASE_NAME = "olivia-bridge";
const DATABASE_VERSION = 2;
const STORE_NAME = "workspace-state";
const LAST_FOLDER_KEY = "last-folder-trail";
const RECENT_FOLDERS_KEY = "recent-folders";
const SNAPSHOT_STORE = "folder-snapshots";
const SCROLL_KEY = "folder-scroll-positions";
const NAS_LINKS_KEY = "nas-folder-links";
const SNAPSHOT_LIMIT = 30;

export type BridgeRecentFolder = {
  id: string;
  trail: BridgeFolderTrailItem[];
  openedAt: number;
};

export type CachedBridgeMark = { version: string; mark: AdobeBridgeMark };
export type CachedBridgeMarks = Record<string, CachedBridgeMark>;

export type BridgeLocalFolderSnapshot = {
  id: string;
  directory: FileSystemDirectoryHandle;
  directoryName: string;
  nestedJpgs: boolean;
  openedAt: number;
  scan: BridgeFolderScan;
  marks: CachedBridgeMarks;
};

type PermissionHandle = FileSystemDirectoryHandle & {
  queryPermission?: (options: { mode: "readwrite" | "read" }) => Promise<BridgeFolderPermission>;
  requestPermission?: (options: { mode: "readwrite" | "read" }) => Promise<BridgeFolderPermission>;
};

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    let blocked = false;
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME);
      if (!request.result.objectStoreNames.contains(SNAPSHOT_STORE)) {
        const store = request.result.createObjectStore(SNAPSHOT_STORE, { keyPath: "id" });
        store.createIndex("directoryName", "directoryName");
        store.createIndex("openedAt", "openedAt");
      }
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error("최근 폴더 저장소가 다른 창에서 열려 있습니다."));
    };
    request.onsuccess = () => {
      const database = request.result;
      if (blocked) database.close();
      else {
        database.onversionchange = () => database.close();
        resolve(database);
      }
    };
    request.onerror = () => reject(request.error ?? new Error("최근 Bridge 폴더 저장소를 열지 못했습니다."));
  });
}

async function transact<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
  storeName = STORE_NAME,
): Promise<T> {
  const database = await openDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      const request = action(transaction.objectStore(storeName));
      let result: T;
      request.onsuccess = () => { result = request.result; };
      request.onerror = () => reject(request.error ?? new Error("최근 Bridge 폴더를 처리하지 못했습니다."));
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error ?? new Error("최근 Bridge 폴더를 처리하지 못했습니다."));
      transaction.onabort = () => reject(transaction.error ?? new Error("최근 Bridge 폴더 처리가 취소되었습니다."));
    });
  } finally {
    database.close();
  }
}

function isFolderTrail(value: unknown): value is BridgeFolderTrailItem[] {
  if (!Array.isArray(value) || !value.length) return false;
  return value.every((item) => {
    if (!item || typeof item !== "object") return false;
    const record = item as Record<string, unknown>;
    const handle = record.handle as { kind?: unknown; name?: unknown } | undefined;
    return typeof record.name === "string" && handle?.kind === "directory" && typeof handle.name === "string";
  });
}

export function bridgeRawMatchDefaultFolder(
  trail: readonly BridgeFolderTrailItem[],
): FileSystemDirectoryHandle | null {
  return trail.length > 1 ? trail.at(-2)?.handle ?? null : null;
}

export function bridgeRawMatchFolderCandidates(
  trail: readonly BridgeFolderTrailItem[],
): BridgeRawFolderCandidate[] {
  const output: BridgeRawFolderCandidate[] = [];
  for (let distance = 0; distance <= 2; distance += 1) {
    const item = trail.at(-(distance + 1));
    if (!item) break;
    output.push({ ...item, distance: distance as 0 | 1 | 2 });
  }
  return output;
}

type ResolvableDirectoryHandle = FileSystemDirectoryHandle & {
  resolve?: (possibleDescendant: FileSystemHandle) => Promise<string[] | null>;
};

/**
 * 네이티브 폴더 선택기로 받은 상위 폴더 권한에서 현재 사진 폴더까지의 trail을 복원한다.
 * 브라우저는 자식 handle만으로 부모를 알 수 없으므로, RAW 매칭 전에 사용자가 상위 폴더를
 * 한 번 허용했을 때만 이 방향으로 경로를 확인한다.
 */
export async function resolveBridgeFolderTrail(
  root: FileSystemDirectoryHandle,
  current: FileSystemDirectoryHandle,
): Promise<BridgeFolderTrailItem[] | null> {
  const resolve = (root as ResolvableDirectoryHandle).resolve;
  if (typeof resolve !== "function") return null;
  const segments = await resolve.call(root, current);
  if (!segments) return null;

  return appendBridgeFolderTrail([{ name: root.name, handle: root }], segments);
}

async function appendBridgeFolderTrail(trail: BridgeFolderTrailItem[], segments: readonly string[]) {
  let directory = trail[trail.length - 1].handle;
  for (const segment of segments) {
    directory = await directory.getDirectoryHandle(segment);
    trail.push({ name: directory.name, handle: directory });
  }
  return trail;
}

export async function findBridgeFileParentTrail(
  file: FileSystemFileHandle,
  trails: ReadonlyArray<readonly BridgeFolderTrailItem[]>,
): Promise<BridgeFolderTrailItem[] | null> {
  const tried = new Set<FileSystemDirectoryHandle>();
  for (const trail of trails) {
    for (let index = trail.length - 1; index >= 0; index -= 1) {
      const ancestor = trail[index];
      if (tried.has(ancestor.handle)) continue;
      tried.add(ancestor.handle);
      try {
        if (await queryBridgeFolderTrailPermission([ancestor], "read") !== "granted") continue;
        const parts = await ancestor.handle.resolve(file);
        if (parts?.length) return await appendBridgeFolderTrail(trail.slice(0, index + 1), parts.slice(0, -1));
      } catch {
        // A recent folder may have been unmounted or lost its permission.
      }
    }
  }
  return null;
}

export async function bridgeRawMatchCandidatesFromJpgFolder(
  jpgFolder: FileSystemDirectoryHandle,
  roots: readonly FileSystemDirectoryHandle[],
): Promise<BridgeRawFolderCandidate[]> {
  for (const root of new Set(roots)) {
    const trail = await resolveBridgeFolderTrail(root, jpgFolder);
    if (trail) return bridgeRawMatchFolderCandidates(trail);
  }
  return [{ name: jpgFolder.name, handle: jpgFolder, distance: 0 }];
}

export async function saveBridgeFolderTrail(trail: readonly BridgeFolderTrailItem[]): Promise<void> {
  if (!trail.length) return;
  await transact("readwrite", (store) => store.put(trail.map((item) => ({ name: item.name, handle: item.handle })), LAST_FOLDER_KEY));
  await rememberBridgeRecentFolders([trail]);
}

export async function readBridgeFolderTrail(): Promise<BridgeFolderTrailItem[] | null> {
  const value = await transact<unknown>("readonly", (store) => store.get(LAST_FOLDER_KEY));
  return isFolderTrail(value) ? value : null;
}

export async function clearBridgeFolderTrail(): Promise<void> {
  await transact("readwrite", (store) => store.delete(LAST_FOLDER_KEY));
}

export async function queryBridgeFolderTrailPermission(trail: readonly BridgeFolderTrailItem[], mode: "read" | "readwrite" = "readwrite"): Promise<BridgeFolderPermission> {
  if (!trail.length) return "denied";
  let result: BridgeFolderPermission = "granted";
  for (const item of trail) {
    const handle = item.handle as PermissionHandle;
    if (typeof handle.queryPermission !== "function") return "prompt";
    const permission = await handle.queryPermission({ mode });
    if (permission === "denied") return "denied";
    if (permission === "prompt") result = "prompt";
  }
  return result;
}

export async function requestBridgeFolderTrailPermission(trail: readonly BridgeFolderTrailItem[], mode: "read" | "readwrite" = "readwrite"): Promise<BridgeFolderPermission> {
  const root = trail[0]?.handle as PermissionHandle | undefined;
  if (!root) return "denied";
  if (typeof root.requestPermission !== "function") return "granted";
  const permission = await root.requestPermission({ mode });
  if (permission !== "granted") return permission;
  return queryBridgeFolderTrailPermission(trail, mode);
}

async function isSameFolder(left: FileSystemDirectoryHandle, right: FileSystemDirectoryHandle) {
  if (left === right) return true;
  if (left.name.normalize("NFC") !== right.name.normalize("NFC") || typeof left.isSameEntry !== "function") return false;
  try {
    return await left.isSameEntry(right);
  } catch {
    return false;
  }
}

export type BridgeNasFolderLink = {
  directory: FileSystemDirectoryHandle;
  selection: RemoteNasSelection;
  sourceKind?: BridgeRawSearchPayload["sourceKind"];
};

type BridgeFolderLinkPurpose = "photos" | "raw-search";
const folderLinkKey = (purpose: BridgeFolderLinkPurpose) => purpose === "raw-search" ? "raw-search-folder-links" : NAS_LINKS_KEY;

export async function readBridgeNasFolderLinks(purpose: BridgeFolderLinkPurpose = "photos"): Promise<BridgeNasFolderLink[]> {
  const value = await transact<unknown>("readonly", (store) => store.get(folderLinkKey(purpose)));
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is BridgeNasFolderLink => entry?.directory?.kind === "directory"
    && typeof entry.selection?.path === "string" && Boolean(entry.selection.path)
    && typeof entry.selection.displayPath === "string" && typeof entry.selection.rootName === "string");
}

let nasFolderLinkWrites = Promise.resolve();

export function rememberBridgeNasFolderLink(link: BridgeNasFolderLink, purpose: BridgeFolderLinkPurpose = "photos"): Promise<void> {
  const queued = nasFolderLinkWrites.catch(() => undefined).then(async () => {
    const previous = await readBridgeNasFolderLinks(purpose);
    const matches = await Promise.all(previous.map((entry) => isSameFolder(entry.directory, link.directory)));
    const links = [link, ...previous.filter((_, index) => !matches[index])].slice(0, SNAPSHOT_LIMIT);
    await transact("readwrite", (store) => store.put(links, folderLinkKey(purpose)));
  });
  nasFolderLinkWrites = queued;
  return queued;
}

export async function findBridgeNasFolderLink(directory: FileSystemDirectoryHandle, links: readonly BridgeNasFolderLink[]) {
  let best: { selection: RemoteNasSelection; childNames: string[]; sourceKind?: BridgeRawSearchPayload["sourceKind"] } | undefined;
  for (const link of links) {
    const source = { selection: link.selection, ...(link.sourceKind ? { sourceKind: link.sourceKind } : {}) };
    if (await isSameFolder(link.directory, directory)) return { ...source, childNames: [] };
    const childNames = await link.directory.resolve?.(directory).catch(() => null);
    if (childNames?.length && (!best || childNames.length < best.childNames.length)) best = { ...source, childNames };
  }
  return best;
}

export async function readBridgeRecentFolders(): Promise<BridgeRecentFolder[]> {
  const value = await transact<unknown>("readonly", (store) => store.get(RECENT_FOLDERS_KEY));
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is BridgeRecentFolder =>
    Boolean(entry && typeof entry.id === "string" && Number.isFinite(entry.openedAt) && isFolderTrail(entry.trail)));
}

let recentFolderWrites = Promise.resolve();

export function rememberBridgeRecentFolders(trails: ReadonlyArray<readonly BridgeFolderTrailItem[]>): Promise<void> {
  const queued = recentFolderWrites.catch(() => undefined).then(async () => {
    const entries = await readBridgeRecentFolders();
    for (const trail of [...trails].reverse()) {
      const directory = trail.at(-1)?.handle;
      if (!directory) continue;
      let matching: BridgeRecentFolder | undefined;
      for (const [index, entry] of entries.entries()) {
        const stored = entry.trail.at(-1)?.handle;
        if (stored && await isSameFolder(stored, directory)) {
          [matching] = entries.splice(index, 1);
          break;
        }
      }
      entries.unshift({
        id: matching?.id ?? crypto.randomUUID(),
        trail: [...trail],
        openedAt: Date.now(),
      });
    }
    await transact("readwrite", (store) => store.put(entries.slice(0, 10), RECENT_FOLDERS_KEY));
  });
  recentFolderWrites = queued;
  return queued;
}

export async function readBridgeLocalFolderSnapshot(directory: FileSystemDirectoryHandle): Promise<BridgeLocalFolderSnapshot | null> {
  const records = await transact<BridgeLocalFolderSnapshot[]>("readonly", (store) =>
    store.index("directoryName").getAll(directory.name.normalize("NFC")), SNAPSHOT_STORE);
  for (const record of records) {
    if (await isSameFolder(record.directory, directory)) return record;
  }
  return null;
}

export async function rememberBridgeToolHandoff<T>(id: string, value: T): Promise<void> {
  await transact("readwrite", (store) => store.put({ value, expiresAt: Date.now() + 60_000 }, `photo-tool:${id}`));
}

export async function takeBridgeToolHandoff<T>(id: string): Promise<T | undefined> {
  const key = `photo-tool:${id}`;
  const entry = await transact<{ value: T; expiresAt: number } | undefined>("readonly", (store) => store.get(key));
  await transact("readwrite", (store) => store.delete(key));
  return entry && entry.expiresAt >= Date.now() ? entry.value : undefined;
}

export async function readBridgeFolderHandle(id: string): Promise<FileSystemDirectoryHandle | null> {
  const snapshot = await transact<BridgeLocalFolderSnapshot | undefined>("readonly", (store) => store.get(id), SNAPSHOT_STORE);
  return snapshot?.scan.classificationScope?.outputDirectory ?? snapshot?.directory ?? null;
}

export async function saveBridgeLocalFolderSnapshot(record: BridgeLocalFolderSnapshot): Promise<void> {
  const { scan } = record;
  const jpgs = scan.jpgs.map((photo) => {
    const stored = { ...photo };
    delete stored.file;
    delete stored.xmpFile;
    return stored;
  });
  const stripXmpFiles = (photos: BridgeFolderScan["raws"]) => photos.map((photo) => {
    const stored = { ...photo };
    delete stored.xmpFile;
    return stored;
  });
  const value = { ...record, scan: { ...scan, jpgs, raws: stripXmpFiles(scan.raws), sidecars: stripXmpFiles(scan.sidecars) } };
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(SNAPSHOT_STORE, "readwrite");
      const store = transaction.objectStore(SNAPSHOT_STORE);
      store.put(value);
      let index = 0;
      const cursor = store.index("openedAt").openKeyCursor(null, "prev");
      cursor.onsuccess = () => {
        const entry = cursor.result;
        if (!entry) return;
        if (index++ >= SNAPSHOT_LIMIT) store.delete(entry.primaryKey);
        entry.continue();
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("폴더 목록을 저장하지 못했습니다."));
    });
  } finally {
    database.close();
  }
}

export async function readBridgeScrollTop(id: string): Promise<number> {
  const positions = await transact<Record<string, { y: number; at: number }> | undefined>(
    "readonly", (store) => store.get(SCROLL_KEY),
  );
  return positions?.[id]?.y ?? 0;
}

export async function saveBridgeScrollTop(id: string, y: number) {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(SCROLL_KEY);
      request.onsuccess = () => {
        const positions: Record<string, { y: number; at: number }> = { ...request.result, [id]: { y, at: Date.now() } };
        const recent = Object.entries(positions).sort((a, b) => b[1].at - a[1].at).slice(0, SNAPSHOT_LIMIT);
        store.put(Object.fromEntries(recent), SCROLL_KEY);
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error ?? new Error("스크롤 위치를 저장하지 못했습니다."));
    });
  } finally {
    database.close();
  }
}

export async function readBridgeFolderFavorites(): Promise<import("./folderTree").BridgeFolderTreeEntry[]> {
  const value = await transact<unknown>("readonly", (store) => store.get("folder-favorites"));
  if (!Array.isArray(value)) return [];
  return value.filter((entry) => entry?.kind === "local" ? isFolderTrail(entry.trail)
    : entry?.kind === "remote" && typeof entry.selection?.path === "string");
}

export async function saveBridgeFolderFavorites(favorites: readonly import("./folderTree").BridgeFolderTreeEntry[]) {
  await transact("readwrite", (store) => store.put(favorites, "folder-favorites"));
}
