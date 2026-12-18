import { createPersonSelectDerivatives } from "./localImageDerivatives";
import type { PersonSelectUploadDerivative } from "./uploadExecution";

// Each lane owns a single worker and decodes at most one original at a time.
// Network concurrency can increase without allocating six full-size image bitmaps.
export function createDerivativePool() {
  const cores = typeof navigator === "undefined" ? 4 : navigator.hardwareConcurrency || 4;
  const count = cores <= 4 ? 1 : cores >= 10 ? 3 : 2;
  const lanes = Array.from({ length: count }, () => ({
    worker: null as Worker | null,
    tail: Promise.resolve(),
  }));
  let cursor = 0;
  let supported = typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined";
  async function convert(lane: typeof lanes[number], file: File) {
    if (supported) {
      try {
        const worker = lane.worker ??= new Worker(new URL("./derivative.worker.ts", import.meta.url));
        const result = await new Promise<PersonSelectUploadDerivative | null>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("사진 변환 시간 초과")), 60_000);
          worker.onmessage = (event) => { clearTimeout(timer); resolve(event.data); };
          worker.onerror = worker.onmessageerror = () => { clearTimeout(timer); reject(new Error("사진 변환 워커 오류")); };
          try { worker.postMessage(file); } catch (error) { clearTimeout(timer); reject(error); }
        });
        if (result) return result;
      } catch {
        lane.worker?.terminate();
        lane.worker = null;
        supported = false;
      }
    }
    return createPersonSelectDerivatives(file);
  }
  return {
    convert(file: File) {
      const lane = lanes[cursor++ % lanes.length];
      const result = lane.tail.then(() => convert(lane, file));
      lane.tail = result.then(() => undefined, () => undefined);
      return result;
    },
    close() {
      for (const lane of lanes) lane.worker?.terminate();
    },
  };
}
