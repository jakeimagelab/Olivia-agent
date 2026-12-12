import { describe, expect, it, vi } from "vitest";
import { readBridgeDrop } from "@/lib/photo-bridge/bridgeDrop";

const transfer = (...items: Pick<DataTransferItem, "kind">[]) => ({
  items: items as unknown as DataTransferItemList,
});

function droppedHandle(kind: FileSystemHandleKind, name: string) {
  const handle = { kind, name };
  return { kind: "file" as const, handle, getAsFileSystemHandle: vi.fn(async () => handle) };
}

describe("Bridge file drops", () => {
  it("captures every handle during the drop and opens directories in drop order", async () => {
    const first = droppedHandle("directory", "촬영 1");
    const photo = droppedHandle("file", "IMG_0001.JPG");
    const second = droppedHandle("directory", "촬영 2");
    const read = readBridgeDrop(transfer(first, photo, second));
    for (const item of [first, photo, second]) expect(item.getAsFileSystemHandle).toHaveBeenCalledOnce();
    await expect(read).resolves.toEqual({ kind: "folders", directories: [first.handle, second.handle] });
  });

  it("passes a photo handle to Bridge and ignores unrelated documents", async () => {
    const document = droppedHandle("file", "견적.pdf");
    const photo = droppedHandle("file", "R5K05250.CR3");
    await expect(readBridgeDrop(transfer(document, photo))).resolves.toEqual({ kind: "photo", file: photo.handle });
    await expect(readBridgeDrop(transfer(document))).resolves.toBeNull();
  });

  it("reports unavailable handles and unsupported browsers", async () => {
    const denied = { kind: "file" as const, getAsFileSystemHandle: vi.fn().mockRejectedValue(new Error("Access denied")) };
    await expect(readBridgeDrop(transfer(denied))).rejects.toThrow("Access denied");
    await expect(readBridgeDrop(transfer({ kind: "file" }))).rejects.toThrow("폴더 열기");
  });
});
