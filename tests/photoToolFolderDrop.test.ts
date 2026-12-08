import { describe, expect, it, vi } from "vitest";
import { readDroppedPhotoFolder } from "@/lib/photo/folderDrop";

const transfer = (...items: Pick<DataTransferItem, "kind">[]) => ({
  items: items as unknown as DataTransferItemList,
});

describe("photo tool folder drop", () => {
  it("captures the directory handle in the drop event", async () => {
    const directory = { name: "촬영", kind: "directory" };
    const read = vi.fn(async () => directory);
    const folder = { kind: "file" as const, getAsFileSystemHandle: read };
    const result = readDroppedPhotoFolder(transfer(folder));
    expect(read).toHaveBeenCalledOnce();
    await expect(result).resolves.toBe(directory);
  });

  it("gives actionable feedback for files, multiple folders and unsupported drops", async () => {
    const file = { kind: "file" as const, getAsFileSystemHandle: async () => ({ kind: "file", name: "R5K05250.JPG" }) };
    await expect(readDroppedPhotoFolder(transfer(file))).rejects.toThrow("사진 파일이 들어 있는 폴더");
    await expect(readDroppedPhotoFolder(transfer(file, file))).rejects.toThrow("한 개만");
    await expect(readDroppedPhotoFolder(transfer({ kind: "file" }))).rejects.toThrow("폴더 선택");
  });
});
