const STORAGE_BUDGET = 2 * 1024 ** 3;
const INDEX_FILE = "usage.json";
const INDEX_LOCK = "olivia-bridge-thumbnail-usage";
const THUMBNAIL_NAME = /^[\da-f]{64}\.jpg$/u;

type Usage = { size: number; accessedAt: number };

let storagePromise: Promise<FileSystemDirectoryHandle | null> | undefined;
let inventoryRead = false;
const pendingUsage = new Map<string, Usage>();
let maintenance: ReturnType<typeof setTimeout> | undefined;
let flushInProgress = false;

function storage() {
  storagePromise ??= (async () => {
    try {
      if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return null;
      const root = await navigator.storage.getDirectory();
      return await root.getDirectoryHandle("bridge-thumbs", { create: true });
    } catch {
      return null;
    }
  })();
  return storagePromise;
}

export async function hasBridgeThumbnailStorage() {
  return Boolean(await storage());
}

async function thumbnailName(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return `${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}.jpg`;
}

async function writeFile(directory: FileSystemDirectoryHandle, name: string, value: Blob | string) {
  const handle = await directory.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(value);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
}

async function readUsageIndex(directory: FileSystemDirectoryHandle): Promise<Map<string, Usage> | null> {
  try {
    const index = await (await directory.getFileHandle(INDEX_FILE)).getFile();
    const values: Array<[string, Usage]> = JSON.parse(await index.text());
    const indexed = new Map<string, Usage>();
    for (const [name, meta] of values) {
      if (THUMBNAIL_NAME.test(name) && Number.isFinite(meta?.size) && Number.isFinite(meta?.accessedAt)) indexed.set(name, meta);
    }
    return indexed;
  } catch {
    return null;
  }
}

async function loadUsage(directory: FileSystemDirectoryHandle, indexed: ReadonlyMap<string, Usage>) {
  const result = new Map<string, Usage>();
  const list = directory as FileSystemDirectoryHandle & { entries(): AsyncIterableIterator<[string, FileSystemHandle]> };
  for await (const [name, handle] of list.entries()) {
    if (handle.kind !== "file" || !THUMBNAIL_NAME.test(name)) continue;
    const metadata = indexed.get(name);
    if (metadata) result.set(name, metadata);
    else {
      const file = await (handle as FileSystemFileHandle).getFile().catch(() => null);
      if (file) result.set(name, { size: file.size, accessedAt: file.lastModified });
    }
  }
  return result;
}

async function flushUsage(directory: FileSystemDirectoryHandle) {
  const indexed = await readUsageIndex(directory);
  const usage = inventoryRead && indexed ? indexed : await loadUsage(directory, indexed ?? new Map());
  inventoryRead = true;
  for (const [name, meta] of pendingUsage) {
    if (meta.accessedAt >= (usage.get(name)?.accessedAt ?? 0)) usage.set(name, meta);
  }
  pendingUsage.clear();

  let total = Array.from(usage.values()).reduce((bytes, meta) => bytes + meta.size, 0);
  if (total > STORAGE_BUDGET) {
    for (const [name, meta] of [...usage].sort((a, b) => a[1].accessedAt - b[1].accessedAt)) {
      if (total <= STORAGE_BUDGET) break;
      if (pendingUsage.has(name)) continue;
      try {
        await directory.removeEntry(name);
      } catch (error) {
        if (!(error instanceof DOMException) || error.name !== "NotFoundError") throw error;
      }
      usage.delete(name);
      total -= meta.size;
    }
  }
  await writeFile(directory, INDEX_FILE, JSON.stringify([...usage]));
}

function scheduleMaintenance(directory: FileSystemDirectoryHandle) {
  if (maintenance || flushInProgress) return;
  maintenance = setTimeout(async () => {
    maintenance = undefined;
    flushInProgress = true;
    try {
      if (navigator.locks) await navigator.locks.request(INDEX_LOCK, () => flushUsage(directory));
      else await flushUsage(directory);
    } catch {
      inventoryRead = false;
    } finally {
      flushInProgress = false;
      if (pendingUsage.size) scheduleMaintenance(directory);
    }
  }, 1_500);
}

function touch(directory: FileSystemDirectoryHandle, name: string, size: number) {
  pendingUsage.set(name, { size, accessedAt: Date.now() });
  scheduleMaintenance(directory);
}

export async function readStoredBridgeThumbnail(key: string): Promise<Blob | null> {
  try {
    const directory = await storage();
    if (!directory) return null;
    const name = await thumbnailName(key);
    const file = await (await directory.getFileHandle(name)).getFile();
    if (!file.size) return null;
    const bytes = await file.arrayBuffer();
    touch(directory, name, file.size);
    return new Blob([bytes], { type: "image/jpeg" });
  } catch {
    return null;
  }
}

export async function touchStoredBridgeThumbnail(key: string, size: number) {
  try {
    const directory = await storage();
    if (!directory) return;
    const name = await thumbnailName(key);
    await directory.getFileHandle(name);
    touch(directory, name, size);
  } catch {
    // A cached blob may have been generated with storage unavailable.
  }
}

export async function storeBridgeThumbnail(key: string, blob: Blob): Promise<void> {
  try {
    const directory = await storage();
    if (!directory) return;
    const name = await thumbnailName(key);
    await writeFile(directory, name, blob);
    touch(directory, name, blob.size);
  } catch {
    // Private mode, quota failures and unavailable OPFS all use the in-memory cache.
  }
}
