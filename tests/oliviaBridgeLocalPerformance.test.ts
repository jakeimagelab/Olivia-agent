import { describe, expect, it, vi } from "vitest";

import { scanBridgeFolder, type BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import { bridgeGridRows, bridgeGridTargetIndex, bridgeGridWindow } from "@/lib/photo-bridge/gridWindow";
import { createBridgeThumbnailTaskQueue } from "@/lib/photo-bridge/thumbnailCache";
import { embeddedBridgeThumbnail } from "@/lib/photo-bridge/thumbnailExif";
import { collectLocalBridgeMarks } from "@/lib/selectMatch/bridgeMarkCollector";
import { readBridgeMarkFromJpegHeader } from "@/lib/selectMatch/bridgeMarkReader";

function jpeg(name: string, value = "photo", lastModified = 100) {
  return new File([value], name, { type: "image/jpeg", lastModified });
}

function fileHandle(file: File) {
  return { kind: "file", name: file.name, getFile: async () => file } as FileSystemFileHandle;
}

function directory(name: string, children: readonly FileSystemHandle[]) {
  return {
    name,
    kind: "directory",
    async *entries() {
      for (const child of children) yield [child.name, child];
    },
  } as unknown as FileSystemDirectoryHandle;
}

function imageWithEmbeddedThumbnail(littleEndian: boolean) {
  const embedded = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const file = new ArrayBuffer(12 + 44 + embedded.length + 2);
  const bytes = new Uint8Array(file);
  bytes.set([0xff, 0xd8, 0xff, 0xe1], 0);
  bytes.set(new TextEncoder().encode("Exif\0\0"), 6);
  new Uint8Array(file, 56, embedded.length).set(embedded);
  const view = new DataView(file);
  view.setUint16(4, file.byteLength - 6);
  view.setUint16(12, littleEndian ? 0x4949 : 0x4d4d);
  view.setUint16(14, 42, littleEndian);
  view.setUint32(16, 8, littleEndian);
  view.setUint32(22, 14, littleEndian);
  view.setUint16(26, 2, littleEndian);
  view.setUint16(28, 0x0201, littleEndian);
  view.setUint16(30, 4, littleEndian);
  view.setUint32(32, 1, littleEndian);
  view.setUint32(36, 44, littleEndian);
  view.setUint16(40, 0x0202, littleEndian);
  view.setUint16(42, 4, littleEndian);
  view.setUint32(44, 1, littleEndian);
  view.setUint32(48, embedded.length, littleEndian);
  return { file, embedded };
}

describe("Olivia Bridge local performance", () => {
  it("shows the current folder before batches of nested JPGs and still walks deeper levels", async () => {
    const photos = Array.from({ length: 205 }, (_, index) => fileHandle(jpeg(`photo${index}.JPG`)));
    const deep = directory("subscene", [fileHandle(jpeg("deep.JPG"))]);
    const root = directory("shoot", [
      fileHandle(jpeg("root.JPG")),
      directory("scene", [deep, ...photos]),
    ]);
    const counts: number[] = [];
    const result = await scanBridgeFolder(root, "shoot", {
      includeNestedJpgs: true, onBatch: ({ jpgs }) => counts.push(jpgs.length),
    });
    expect(counts).toEqual([1, 201]);
    expect(result.jpgs).toHaveLength(207);
    expect(result.jpgs.some((photo) => photo.relativePath === "scene/subscene/deep.JPG")).toBe(true);
    expect(result.folderImageCounts).toEqual({ scene: 206 });
  });

  it("abandons an old folder at a batch boundary", async () => {
    const controller = new AbortController();
    const child = directory("scene", [fileHandle(jpeg("old.JPG"))]);
    const visit = vi.spyOn(child as FileSystemDirectoryHandle & { entries(): AsyncIterable<unknown> }, "entries");
    const onBatch = vi.fn(() => controller.abort());
    await expect(scanBridgeFolder(directory("shoot", [fileHandle(jpeg("root.JPG")), child]), "shoot", {
      includeNestedJpgs: true, signal: controller.signal, onBatch,
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(onBatch).toHaveBeenCalledTimes(1);
    expect(visit).not.toHaveBeenCalled();
  });

  it("reports files and subfolders that could not be read and keeps the readable JPGs", async () => {
    const unreadable = {
      name: "disconnected", kind: "directory",
      entries: () => { throw new DOMException("unavailable", "NotReadableError"); },
    } as unknown as FileSystemDirectoryHandle;
    const file = {
      name: "missing.JPG", kind: "file",
      getFile: async () => { throw new DOMException("missing", "NotFoundError"); },
    } as unknown as FileSystemFileHandle;
    const result = await scanBridgeFolder(directory("shoot", [unreadable, file, fileHandle(jpeg("ok.JPG"))]), "shoot", { includeNestedJpgs: true });
    expect(result.jpgs.map(({ name }) => name)).toEqual(["ok.JPG"]);
    expect(result.unreadableFolders).toEqual(["disconnected"]);
    expect(result.unreadableFiles).toEqual(["missing.JPG"]);
  });

  it.each([true, false])("locates the EXIF IFD1 JPEG with little-endian=%s", async (littleEndian) => {
    const { file, embedded } = imageWithEmbeddedThumbnail(littleEndian);
    const thumbnail = embeddedBridgeThumbnail(file);
    expect(thumbnail?.type).toBe("image/jpeg");
    expect(new Uint8Array(await thumbnail!.arrayBuffer())).toEqual(embedded);
    expect(embeddedBridgeThumbnail(file.slice(0, 36))).toBeNull();
  });

  it("prioritizes visible thumbnail decodes and removes canceled work", async () => {
    const queue = createBridgeThumbnailTaskQueue(1);
    const order: string[] = [];
    let release = () => {};
    const busy = queue.run(() => new Promise<void>((resolve) => { release = resolve; }));
    const controller = new AbortController();
    const canceled = queue.run(async () => { order.push("canceled"); }, { signal: controller.signal, priority: () => 1 });
    const canceledResult = expect(canceled).rejects.toMatchObject({ name: "AbortError" });
    const far = queue.run(async () => { order.push("far"); }, { priority: () => 2 });
    const visible = queue.run(async () => { order.push("visible"); }, { priority: () => 0 });
    controller.abort();
    await Promise.resolve();
    release();
    await Promise.all([busy, visible, far, canceledResult]);
    expect(order).toEqual(["visible", "far"]);
  });

  it("reuses rating fingerprints and reads the changed sidecar only", async () => {
    const photo = (id: string, rating: number, xmpTime: number): BridgeJpgFile => {
      const file = jpeg(`${id}.JPG`);
      const xmpFile = new File([`<rdf:Description xmp:Rating="${rating}" xmp:Label="Select"/>`], `${id}.xmp`, { lastModified: xmpTime });
      return {
        id, name: file.name, relativePath: `scene/${file.name}`, relativeDirectory: "scene",
        extension: "JPG", size: file.size, lastModified: file.lastModified, file, xmpFile,
      };
    };
    const a = photo("a", 5, 100);
    const b = photo("b", 5, 100);
    const opts = {
      refresh: false,
      signal: new AbortController().signal,
      priority: { urgent: true },
      visibleIds: () => ["a", "b"],
      onProgress: () => undefined,
    };
    const initial = await collectLocalBridgeMarks([a, b], { ...opts, cached: {} });
    const unchanged = vi.spyOn(a.xmpFile!, "text");
    const changed = photo("b", 4, 200);
    const changedRead = vi.spyOn(changed.xmpFile!, "text");
    const verified = await collectLocalBridgeMarks([a, changed], { ...opts, cached: initial.marks });
    expect(unchanged).not.toHaveBeenCalled();
    expect(changedRead).toHaveBeenCalledTimes(1);
    expect(verified.status).toMatchObject({ total: 2, read: 2, failed: 0 });
    expect(verified.marks.a.mark.rating).toBe(5);
    expect(verified.marks.b.mark.rating).toBe(4);
  });

  it("reads JPEG XMP before the image scan without opening the first megabyte", async () => {
    const xmp = new TextEncoder().encode('<rdf:Description xmp:Rating="5" xmp:Label="Select"/>');
    const file = new File([
      new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, xmp.length + 2]),
      xmp,
      new Uint8Array([0xff, 0xda, 0, 2]),
      new Uint8Array(1024 * 1024),
    ], "rated.JPG");
    const slice = vi.spyOn(file, "slice");
    await expect(readBridgeMarkFromJpegHeader(file)).resolves.toEqual({ rating: 5, colorLabel: 6 });
    expect(slice.mock.calls).toEqual([[0, 128 * 1024]]);
  });

  it("windows mixed-height rows and navigates through cards outside the DOM", () => {
    const metrics = { columns: 6, cardWidth: 150, columnGap: 10, rowGap: 10, cardHeights: [120, 122, 145, 147] };
    const counts = Array.from({ length: 2988 }, (_, index) => index % 4);
    const rows = bridgeGridRows(metrics, counts);
    const range = bridgeGridWindow(rows.offsets, 10_000, 680);
    expect(range.renderStart).toBeGreaterThan(0);
    expect((range.renderEnd - range.renderStart) * metrics.columns).toBeLessThanOrEqual(100);
    expect(range.renderStart).toBe(range.firstVisible - 2);
    expect(range.renderEnd).toBe(range.lastVisible + 2);
    expect(bridgeGridTargetIndex(39, counts.length, metrics.columns, "down")).toBe(45);
    expect(bridgeGridTargetIndex(9, 11, 4, "down")).toBe(9);
    expect(bridgeGridTargetIndex(3, 6, 4, "down")).toBe(5);
  });
});
