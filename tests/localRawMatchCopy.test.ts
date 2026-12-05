import { describe, expect, it } from "vitest";

import type { ApprovedCaptureMatch, CaptureMatchPreflight } from "@/lib/selectMatch/captureMatch";
import { copyLocalRawMatches } from "@/lib/selectMatch/localRawMatchCopy";

class MemoryFolder {
  files = new Map<string, Blob>();
  folders = new Map<string, MemoryFolder>();
  failWrite = false;

  constructor(readonly name: string) {}

  async getDirectoryHandle(name: string, options?: FileSystemGetDirectoryOptions) {
    const existing = this.folders.get(name);
    if (existing) return existing;
    if (!options?.create) throw new DOMException("폴더 없음", "NotFoundError");
    const folder = new MemoryFolder(name);
    this.folders.set(name, folder);
    return folder;
  }

  async getFileHandle(name: string, options?: FileSystemGetFileOptions) {
    if (!this.files.has(name)) {
      if (!options?.create) throw new DOMException("파일 없음", "NotFoundError");
      this.files.set(name, new Blob());
    }
    return {
      name,
      getFile: async () => new File([this.files.get(name)!], name),
      createWritable: async () => {
        const chunks: BlobPart[] = [];
        const close = () => { this.files.set(name, new Blob(chunks)); };
        const stream = new WritableStream<Uint8Array>({
          write: (chunk) => {
            if (this.failWrite && name.endsWith(".CR3")) throw new Error("쓰기 중 오류");
            chunks.push(new Uint8Array(chunk));
          },
          close,
        });
        return Object.assign(stream, { write: async (value: string) => { chunks.push(value); }, close: async () => close() });
      },
    } as FileSystemFileHandle;
  }

  async removeEntry(name: string) { this.files.delete(name); }

  asHandle() { return this as unknown as FileSystemDirectoryHandle; }
}

async function fixture() {
  const root = new MemoryFolder("RAW");
  const approvedMatches: ApprovedCaptureMatch[] = [];
  for (const [folderName, rawBytes] of [["카메라1", "raw-1"], ["카메라2", "raw-2"]]) {
    const folder = await root.getDirectoryHandle(folderName, { create: true });
    folder.files.set("R5K05847.CR3", new Blob([rawBytes]));
    folder.files.set("R5K05847.JPG", new Blob(["jpg"]));
    const candidate = {
      id: folderName, fileSize: rawBytes.length, captureTime: null, differenceMs: null,
      entry: {
        fileHandle: await folder.getFileHandle("R5K05847.CR3"), dirHandle: folder.asHandle(),
        relativePath: `RAW/${folderName}/R5K05847.CR3`,
      },
    };
    approvedMatches.push({
      item: {
        id: folderName, jpgCaptureTime: null, candidates: [candidate], status: "missing_time", confirmedCandidateId: null,
        jpg: {
          id: folderName, name: "R5K05847.JPG", basename: "r5k05847", relativePath: `${folderName}/R5K05847.JPG`, thumbUrl: null,
          handle: await folder.getFileHandle("R5K05847.JPG"),
        },
      },
      manual: true,
      candidate,
    });
  }
  const preflight: CaptureMatchPreflight = {
    items: approvedMatches.map(({ item }) => item), rawFound: 2, confirmed: 0, timeMismatch: 0, multipleCandidates: 0, missingTime: 2, rawMissing: 0,
  };
  const run = (shouldCancel = () => false) => copyLocalRawMatches({
    rawDirectory: root.asHandle(), preflight, approvedMatches, shouldCancel, onProgress: () => undefined,
  });
  return { root, run };
}

describe("local RAW match copy", () => {
  it("copies colliding filenames into separate folders, verifies retries, and preserves the originals", async () => {
    const { root, run } = await fixture();
    expect(await run()).toMatchObject({ copied: 2, alreadyCopied: 0, failedNames: [], logWritten: true, outputPath: "RAW/Selected_RAW" });
    const output = root.folders.get("Selected_RAW")!;
    expect(await output.folders.get("카메라1")!.files.get("R5K05847.CR3")!.text()).toBe("raw-1");
    expect(await output.folders.get("카메라2")!.files.get("R5K05847.CR3")!.text()).toBe("raw-2");
    expect(await output.files.get("_match_log.csv")!.text()).toContain('"수동선택"');
    expect(await root.folders.get("카메라1")!.files.get("R5K05847.JPG")!.text()).toBe("jpg");
    expect(await root.folders.get("카메라1")!.files.get("R5K05847.CR3")!.text()).toBe("raw-1");
    expect(await run()).toMatchObject({ copied: 0, alreadyCopied: 2, failedNames: [] });
  });

  it("keeps preexisting data and removes an incomplete copy so it can be retried", async () => {
    const { root, run } = await fixture();
    const output = await root.getDirectoryHandle("Selected_RAW", { create: true });
    const first = await output.getDirectoryHandle("카메라1", { create: true });
    first.files.set("R5K05847.CR3", new Blob(["other"]));
    const second = await output.getDirectoryHandle("카메라2", { create: true });
    second.failWrite = true;
    const failed = await run();
    expect(failed).toMatchObject({ copied: 0, alreadyCopied: 0 });
    expect(failed.failedNames).toHaveLength(2);
    expect(await first.files.get("R5K05847.CR3")!.text()).toBe("other");
    expect(second.files.has("R5K05847.CR3")).toBe(false);

    second.failWrite = false;
    expect(await run()).toMatchObject({ copied: 1, alreadyCopied: 0 });
    expect(await second.files.get("R5K05847.CR3")!.text()).toBe("raw-2");
  });
});
