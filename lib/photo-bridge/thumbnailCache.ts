import { readBridgePhotoFile, type BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import { embeddedBridgeThumbnail } from "@/lib/photo-bridge/thumbnailExif";
import { readStoredBridgeThumbnail, storeBridgeThumbnail, touchStoredBridgeThumbnail } from "@/lib/photo-bridge/thumbnailStorage";

type QueueOptions = { signal?: AbortSignal; priority?: () => number };
type QueueTask = {
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  priority: () => number;
  removeAbort: () => void;
};

export function createBridgeThumbnailTaskQueue(concurrency = 4) {
  const limit = Math.max(1, Math.trunc(concurrency));
  const waiting: QueueTask[] = [];
  let active = 0;

  const drain = () => {
    while (active < limit && waiting.length) {
      let next = 0;
      for (let index = 1; index < waiting.length; index += 1) {
        if (waiting[index].priority() < waiting[next].priority()) next = index;
      }
      const [task] = waiting.splice(next, 1);
      task.removeAbort();
      active += 1;
      void Promise.resolve().then(task.run).then(task.resolve, task.reject).finally(() => {
        active -= 1;
        drain();
      });
    }
  };

  return {
    run<T>(run: () => Promise<T>, { signal, priority = () => 0 }: QueueOptions = {}) {
      return new Promise<T>((resolve, reject) => {
        signal?.throwIfAborted();
        const abort = () => {
          const index = waiting.indexOf(task);
          if (index >= 0) waiting.splice(index, 1);
          reject(signal?.reason);
        };
        const task: QueueTask = {
          run,
          resolve: (value) => resolve(value as T),
          reject,
          priority,
          removeAbort: () => signal?.removeEventListener("abort", abort),
        };
        signal?.addEventListener("abort", abort, { once: true });
        waiting.push(task);
        drain();
      });
    },
  };
}

const MAX_THUMBNAILS = 600;
const cachedBlobs = new Map<string, Blob>();
const idleWorkers: Worker[] = [];
const visibleEntries = new Map<string, ThumbnailEntry>();
const peekQueue = createBridgeThumbnailTaskQueue(12);
let decodeQueue: ReturnType<typeof createBridgeThumbnailTaskQueue> | undefined;

export type BridgeThumbnailPriority = 0 | 1 | 2;
type Subscriber = {
  priority: BridgeThumbnailPriority;
  onUrl?: (url: string, cached: boolean) => void;
  onError?: (message: string) => void;
  onSettled?: () => void;
};

type ThumbnailEntry = {
  controller: AbortController;
  subscribers: Set<Subscriber>;
  url?: string;
  blob?: Blob;
  hit: boolean;
  settled: boolean;
  error?: string;
};

function workerDecode(file: File, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = idleWorkers.pop() ?? new Worker(new URL("./workers/thumbnail-worker.ts", import.meta.url), { type: "module" });
    const cleanup = (reuse: boolean) => {
      worker.onmessage = null;
      worker.onerror = null;
      signal.removeEventListener("abort", abort);
      if (reuse) idleWorkers.push(worker);
      else worker.terminate();
    };
    const abort = () => {
      cleanup(false);
      reject(signal.reason);
    };
    worker.onmessage = ({ data }: MessageEvent<{ blob?: Blob; error?: string }>) => {
      cleanup(true);
      if (data.blob) resolve(data.blob);
      else reject(new Error(data.error || "썸네일을 만들지 못했습니다."));
    };
    worker.onerror = () => {
      cleanup(false);
      reject(new Error("썸네일 작업을 실행하지 못했습니다."));
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      worker.postMessage(file);
    } catch (error) {
      cleanup(false);
      reject(error);
    }
  });
}

function cacheKey(photo: BridgeJpgFile) {
  return photo.thumbnailFolderKey
    ? [photo.thumbnailFolderKey, photo.relativePath, photo.size, photo.lastModified].join("\0")
    : photo.id;
}

function settle(entry: ThumbnailEntry, error?: string) {
  if (entry.controller.signal.aborted) return;
  entry.settled = true;
  entry.error = error;
  for (const subscriber of entry.subscribers) {
    if (error) subscriber.onError?.(error);
    subscriber.onSettled?.();
  }
}

function publish(entry: ThumbnailEntry) {
  if (!entry.blob || ![...entry.subscribers].some((subscriber) => subscriber.onUrl)) return;
  if (!entry.url) {
    const urls = [...visibleEntries.values()].filter((item) => item.url);
    if (urls.length >= MAX_THUMBNAILS) {
      const oldest = urls.find((item) => item !== entry);
      if (oldest?.url) {
        URL.revokeObjectURL(oldest.url);
        oldest.url = undefined;
      }
    }
    entry.url = URL.createObjectURL(entry.blob);
  }
  for (const subscriber of entry.subscribers) subscriber.onUrl?.(entry.url, entry.hit);
}

function rememberBlob(key: string, blob: Blob) {
  cachedBlobs.delete(key);
  cachedBlobs.set(key, blob);
  if (cachedBlobs.size > MAX_THUMBNAILS) cachedBlobs.delete(cachedBlobs.keys().next().value!);
}

async function loadThumbnail(photo: BridgeJpgFile, key: string, entry: ThumbnailEntry, retry: boolean) {
  const { signal } = entry.controller;
  const priority = () => Math.min(...Array.from(entry.subscribers, (subscriber) => subscriber.priority));
  const memory = retry ? undefined : cachedBlobs.get(key);
  const cached = memory ?? (photo.thumbnailFolderKey && !retry
    ? await peekQueue.run(() => readStoredBridgeThumbnail(key), { signal, priority })
    : null);
  signal.throwIfAborted();
  if (cached) {
    rememberBlob(key, cached);
    if (memory && photo.thumbnailFolderKey) void touchStoredBridgeThumbnail(key, memory.size);
    entry.blob = cached;
    entry.hit = true;
    publish(entry);
    return;
  }

  const file = await peekQueue.run(async () => {
    const source = retry && photo.handle ? await photo.handle.getFile() : await readBridgePhotoFile(photo);
    signal.throwIfAborted();
    if ([...entry.subscribers].some((subscriber) => subscriber.onUrl)) {
      const embedded = embeddedBridgeThumbnail(await source.slice(0, 128 * 1024).arrayBuffer());
      signal.throwIfAborted();
      if (embedded) {
        entry.blob = embedded;
        publish(entry);
      }
    }
    return source;
  }, { signal, priority });
  decodeQueue ??= createBridgeThumbnailTaskQueue(Math.max(2, Math.min(6, (navigator.hardwareConcurrency || 4) - 2)));
  const final = await decodeQueue.run(() => workerDecode(file, signal), { signal, priority });
  signal.throwIfAborted();
  rememberBlob(key, final);
  const previous = entry.url;
  entry.url = undefined;
  entry.blob = final;
  if (previous) URL.revokeObjectURL(previous);
  publish(entry);
  if (photo.thumbnailFolderKey) void storeBridgeThumbnail(key, final);
}

export function subscribeBridgeThumbnail(photo: BridgeJpgFile, subscriber: Subscriber, retry = false) {
  const key = cacheKey(photo);
  let entry = visibleEntries.get(key);
  if (!entry) {
    entry = { controller: new AbortController(), subscribers: new Set(), hit: false, settled: false };
    visibleEntries.set(key, entry);
    const current = entry;
    void loadThumbnail(photo, key, current, retry).then(
      () => settle(current),
      (error: unknown) => settle(current, error instanceof Error ? error.message : "썸네일을 읽지 못했습니다."),
    );
  }
  const current = entry;
  entry.subscribers.add(subscriber);
  if (entry.blob) publish(entry);
  if (entry.settled) queueMicrotask(() => {
    if (!current.subscribers.has(subscriber)) return;
    if (current.error) subscriber.onError?.(current.error);
    subscriber.onSettled?.();
  });
  return {
    priority(next: BridgeThumbnailPriority) { subscriber.priority = next; },
    release() {
      current.subscribers.delete(subscriber);
      if (current.url && ![...current.subscribers].some((listener) => listener.onUrl)) {
        URL.revokeObjectURL(current.url);
        current.url = undefined;
      }
      if (current.subscribers.size) return;
      current.controller.abort();
      if (visibleEntries.get(key) === current) visibleEntries.delete(key);
    },
  };
}
