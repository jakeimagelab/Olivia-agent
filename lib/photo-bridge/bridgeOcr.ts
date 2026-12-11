import { readBridgePhotoFile, type BridgeJpgFile } from "./bridgeFiles";

export type BridgeOcrWorkerResult =
  | { kind: "text"; text: string }
  | { kind: "unreadable" }
  | { kind: "unavailable" };

export type BridgeOcrProgress = {
  processed: number;
  total: number;
  failed: number;
  matches: ReadonlySet<string>;
};

export function normalizeBridgeOcrText(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[\s\u200b]+/gu, "");
}

function readPhotoText(worker: Worker, photo: File, signal: AbortSignal): Promise<string | null> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const cleanup = () => {
      clearTimeout(timeout);
      worker.removeEventListener("message", onResult);
      worker.removeEventListener("error", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const onError = () => {
      cleanup();
      reject(new Error("OCR을 실행하지 못했습니다. 검색을 다시 시도해 주세요."));
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason);
    };
    const onResult = ({ data }: MessageEvent<BridgeOcrWorkerResult>) => {
      if (data.kind === "unavailable") {
        onError();
        return;
      }
      cleanup();
      resolve(data.kind === "text" ? normalizeBridgeOcrText(data.text) : null);
    };
    const timeout = setTimeout(onError, 60_000);
    worker.addEventListener("message", onResult, { once: true });
    worker.addEventListener("error", onError, { once: true });
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      worker.postMessage(photo);
    } catch {
      onError();
    }
  });
}

export async function searchBridgePhotoText({
  photos, query, index, signal, onProgress,
}: {
  photos: readonly BridgeJpgFile[];
  query: string;
  index: Map<string, string>;
  signal: AbortSignal;
  onProgress: (progress: BridgeOcrProgress) => void;
}): Promise<BridgeOcrProgress> {
  const term = normalizeBridgeOcrText(query);
  const matches = new Set<string>();
  let worker: Worker | undefined;
  let processed = 0;
  let failed = 0;
  let lastProgress = 0;
  const report = () => ({ processed, total: photos.length, failed, matches: new Set(matches) });
  try {
    for (const photo of photos) {
      signal.throwIfAborted();
      let text = index.get(photo.id);
      if (text === undefined) {
        const file = await readBridgePhotoFile(photo).catch(() => null);
        signal.throwIfAborted();
        if (file) {
          worker ??= new Worker(new URL("./workers/ocr-worker.ts", import.meta.url), { type: "module" });
          text = await readPhotoText(worker, file, signal) ?? undefined;
        }
        if (text !== undefined) index.set(photo.id, text);
      }
      if (text === undefined) failed += 1;
      else if (term && text.includes(term)) matches.add(photo.id);
      processed += 1;
      const now = performance.now();
      if (now - lastProgress >= 180) {
        onProgress(report());
        lastProgress = now;
      }
    }
    return report();
  } finally {
    worker?.terminate();
  }
}
