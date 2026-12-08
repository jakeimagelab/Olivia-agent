import { describe, expect, it, vi } from "vitest";

import { scanBridgeCameraFolderScope } from "@/lib/photo-bridge/cameraFolderScope";
import { sortBridgeJpgs, type BridgeFolderScan, type BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";

class TestDirectory {
  readonly kind = "directory" as const;
  readonly children = new Map<string, TestDirectory | { name: string; kind: "file" }>();

  constructor(readonly name: string) {}

  add(entry: TestDirectory | { name: string; kind: "file" }) {
    this.children.set(entry.name, entry);
    return this;
  }

  async *entries(): AsyncIterableIterator<[string, FileSystemHandle]> {
    for (const directory of this.children.values()) {
      yield [directory.name, directory as unknown as FileSystemHandle];
    }
  }
}

const EMPTY_SCAN: BridgeFolderScan = {
  folders: [],
  jpgs: [],
  raws: [],
  sidecars: [],
  ignoredCount: 0,
  nestedJpgCount: 0,
  unreadableFolderCount: 0,
};

function photo(parent: TestDirectory, name: string, timestamp: number): BridgeJpgFile {
  return {
    id: `${parent.name}:${name}`,
    name,
    relativeDirectory: "",
    relativePath: name,
    extension: "JPG",
    parentHandle: parent as unknown as FileSystemDirectoryHandle,
    size: 100,
    lastModified: timestamp,
  };
}

describe("카메라 하위 폴더 분류 범위", () => {
  it.each([
    ["100MSDCF", "101MSDCF"],
    ["김대식_100MSDCF_JPG", "김대식_101MSDCF_JPG"],
  ])("JPG전체의 %s와 %s에서 사진을 읽고 중복 파일명을 구분한다", async (firstName, secondName) => {
    const project = new TestDirectory("0923_전주푸른안과");
    const jpgRoot = new TestDirectory("JPG전체");
    const first = new TestDirectory(firstName);
    const second = new TestDirectory(secondName);
    jpgRoot.add(first).add(second);
    project.add(jpgRoot);
    const scanFolder = vi.fn(async (directory: FileSystemDirectoryHandle) => ({
      ...EMPTY_SCAN,
      jpgs: [photo(directory as unknown as TestDirectory, "IMG_0001.JPG", directory.name === firstName ? 1 : 2)],
    }));

    const result = await scanBridgeCameraFolderScope({
      directory: first as unknown as FileSystemDirectoryHandle,
      trail: [project, jpgRoot, first].map((handle) => ({ name: handle.name, handle: handle as unknown as FileSystemDirectoryHandle })),
      folderPath: `0923_전주푸른안과 / JPG전체 / ${firstName}`,
      scanFolder,
    });

    expect(result?.classificationScope?.outputDirectory).toBe(jpgRoot);
    expect(result?.classificationScope?.sourceFolderNames).toEqual([firstName, secondName]);
    expect(result?.jpgs.map((entry) => entry.classificationName)).toEqual([
      `${firstName}_IMG_0001.JPG`,
      `${secondName}_IMG_0001.JPG`,
    ]);
    expect(result?.jpgs.map((entry) => entry.sourceName)).toEqual(["IMG_0001.JPG", "IMG_0001.JPG"]);
    expect(sortBridgeJpgs((result?.jpgs ?? []).map((entry, index) => ({
      ...entry,
      captureTimestamp: index === 0 ? 2_000 : 1_000,
    })), "capture").map((entry) => entry.relativeDirectory)).toEqual([secondName, firstName]);
    expect(scanFolder).toHaveBeenCalledTimes(2);
  });
  it("새로 분리한 묶음과 기존 JPG전체 파일을 같은 화면에서 읽는다", async () => {
    const project = new TestDirectory("김대식");
    const grouped = new TestDirectory("김대식_100MSDCF_JPG");
    const jpgRoot = new TestDirectory("JPG전체").add(grouped).add({ name: "previous.JPG", kind: "file" });
    project.add(jpgRoot);
    const scanFolder = vi.fn(async (directory: FileSystemDirectoryHandle) => ({
      ...EMPTY_SCAN,
      jpgs: [photo(directory as unknown as TestDirectory, directory.name === "JPG전체" ? "previous.JPG" : "IMG_0001.JPG", 1)],
    }));

    const result = await scanBridgeCameraFolderScope({
      directory: jpgRoot as unknown as FileSystemDirectoryHandle,
      trail: [project, jpgRoot].map((handle) => ({ name: handle.name, handle: handle as unknown as FileSystemDirectoryHandle })),
      folderPath: "김대식 / JPG전체",
      scanFolder,
    });

    expect(result?.jpgs.map((entry) => entry.relativePath).sort()).toEqual([
      "previous.JPG", "김대식_100MSDCF_JPG/IMG_0001.JPG",
    ]);
    expect(scanFolder.mock.calls[0]?.[0].name).toBe("JPG전체");
    expect(scanFolder).toHaveBeenCalledWith(jpgRoot, "김대식 / JPG전체", expect.objectContaining({ includeNestedJpgs: false }));
  });

});
