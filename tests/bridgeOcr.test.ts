import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeBridgeOcrText, searchBridgePhotoText, type BridgeOcrWorkerResult } from "@/lib/photo-bridge/bridgeOcr";
import type { BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";

function photo(id: string, name: string): BridgeJpgFile {
  const file = new File([id], name, { type: "image/jpeg", lastModified: 1 });
  return { id, name, file, relativeDirectory: "", relativePath: name, extension: "JPG", size: file.size, lastModified: file.lastModified };
}

function mockWorker(read: (id: string) => BridgeOcrWorkerResult | undefined) {
  const terminate = vi.fn();
  const post = vi.fn();
  vi.stubGlobal("Worker", class extends EventTarget {
    terminate = terminate;
    async postMessage(file: File) {
      post(file.name);
      const result = read(await file.text());
      if (result) this.dispatchEvent(new MessageEvent("message", { data: result }));
    }
  });
  return { terminate, post };
}

afterEach(() => vi.unstubAllGlobals());

describe("Bridge photo text search", () => {
  it("normalizes Unicode, case and OCR spacing", () => {
    expect(normalizeBridgeOcrText("별빛\n 의원 ＰＨＯＴＯＮ".normalize("NFD"))).toBe("별빛의원photon");
  });

  it("reuses recognized text by file identity and retries unreadable photos", async () => {
    const reads = mockWorker((id) => id === "a" ? { kind: "text", text: "별빛\n의원" }
      : id === "b" ? { kind: "text", text: "PHOTON STUDIO" } : { kind: "unreadable" });
    const options = {
      photos: [photo("a", "IMG_001.JPG"), photo("b", "IMG_001.JPG"), photo("c", "IMG_002.JPG")],
      index: new Map<string, string>(),
      signal: new AbortController().signal,
      onProgress: vi.fn(),
    };
    expect(await searchBridgePhotoText({ ...options, query: "별빛 의원" })).toEqual({ processed: 3, total: 3, failed: 1, matches: new Set(["a"]) });
    reads.post.mockClear();
    expect((await searchBridgePhotoText({ ...options, query: "photon studio" })).matches).toEqual(new Set(["b"]));
    expect(reads.post.mock.calls).toEqual([["IMG_002.JPG"]]);
    expect(reads.terminate).toHaveBeenCalledTimes(2);
  });

  it("stops the worker when a scan is canceled", async () => {
    const reads = mockWorker(() => undefined);
    const controller = new AbortController();
    const scanning = searchBridgePhotoText({
      photos: [photo("a", "IMG_001.JPG")], query: "text", index: new Map(),
      signal: controller.signal, onProgress: vi.fn(),
    });
    const rejected = expect(scanning).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(reads.post).toHaveBeenCalledOnce());
    controller.abort();
    await rejected;
    expect(reads.terminate).toHaveBeenCalledOnce();
  });

  it("reports a failed OCR engine without submitting the remaining photos", async () => {
    const reads = mockWorker(() => ({ kind: "unavailable" }));
    await expect(searchBridgePhotoText({
      photos: [photo("a", "IMG_001.JPG"), photo("b", "IMG_002.JPG")], query: "text", index: new Map(),
      signal: new AbortController().signal, onProgress: vi.fn(),
    })).rejects.toThrow("OCR을 실행하지 못했습니다.");
    expect(reads.post).toHaveBeenCalledOnce();
    expect(reads.terminate).toHaveBeenCalledOnce();
  });
});
