import { describe, expect, it, vi } from "vitest";

import {
  loadLocalBridgeFolderSnapshot,
  loadRemoteBridgeFolderSnapshot,
} from "@/lib/photo-bridge/folderLoader";
import { bridgeLocalPhotoId, type BridgeFolderScan, type BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import { readBridgeLocalFolderMarks, saveBridgeLocalFolderMarks } from "@/lib/photo-bridge/folderSession";
import { matchesBridgeSelectionView } from "@/lib/photo-bridge/labels";

const EMPTY_SCAN: BridgeFolderScan = {
  folders: [],
  jpgs: [],
  raws: [],
  sidecars: [],
  ignoredCount: 0,
  nestedJpgCount: 0,
  unreadableFolderCount: 0,
};

function storageWith(values: Record<string, string>) {
  return { getItem: (key: string) => values[key] ?? null };
}

function localPhoto(folderPath: string, relativePath: string): BridgeJpgFile {
  const segments = relativePath.split("/");
  const name = segments.pop()!;
  return {
    id: bridgeLocalPhotoId(folderPath, relativePath, 100, 200),
    name,
    relativeDirectory: segments.join("/"),
    relativePath,
    extension: "JPG",
    size: 100,
    lastModified: 200,
  };
}

describe("Bridge folder loader", () => {
  it("로컬 폴더 스캔과 저장된 표시값을 하나의 스냅샷으로 만든다", async () => {
    const directory = { name: "JPG" } as FileSystemDirectoryHandle;
    const trail = [
      { name: "촬영", handle: { name: "촬영" } as FileSystemDirectoryHandle },
      { name: "JPG", handle: directory },
    ];
    const scan: BridgeFolderScan = {
      ...EMPTY_SCAN,
      jpgs: [{
        id: "photo-a",
        name: "A.JPG",
        relativeDirectory: "",
        relativePath: "A.JPG",
        extension: "JPG",
        size: 100,
        lastModified: 200,
      }],
    };
    const scanFolder = vi.fn(async () => scan);
    const snapshot = await loadLocalBridgeFolderSnapshot({
      directory,
      trail,
      includeNestedJpgs: true,
      storage: storageWith({
        "olivia-bridge-selection-source:촬영/JPG": "both",
        "olivia-bridge:marks:촬영 / JPG": JSON.stringify({
          ratings: { "photo-a": 5 },
          colorLabels: { "photo-a": 6 },
        }),
      }),
      scanFolder,
    });

    expect(scanFolder).toHaveBeenCalledWith(directory, "촬영 / JPG", {
      includeNestedJpgs: true,
      maxDepth: 5,
    });
    expect(snapshot.selectionSource).toBe("both");
    expect(snapshot.scan).toBe(scan);
    expect(snapshot.marksByName).toEqual({
      ratings: { "A.JPG": 5 },
      colorLabels: { "A.JPG": 6 },
    });
  });

  it("하위 폴더의 별점·컬러 셀렉을 상위 보기로 올리되 동명 사진을 구분한다", async () => {
    const folderPath = "JPG전체";
    const rehearsal = localPhoto(folderPath, "1. 리허설/A.JPG");
    const show = localPhoto(folderPath, "2. 본공연/A.JPG");
    const finale = localPhoto(folderPath, "2. 본공연/피날레/B.JPG");
    const savedShow = localPhoto("JPG전체 / 2. 본공연", "A.JPG");
    const savedFinale = localPhoto("JPG전체 / 2. 본공연 / 피날레", "B.JPG");
    const storage = storageWith({
      ["olivia-bridge:marks:JPG전체 / 2. 본공연".normalize("NFD")]: JSON.stringify({ ratings: { [savedShow.id]: 5 } }),
      "olivia-bridge:marks:JPG전체 / 2. 본공연 / 피날레": JSON.stringify({ colorLabels: { [savedFinale.id]: 6 } }),
    });
    const directory = { name: folderPath, async *entries() {} } as unknown as FileSystemDirectoryHandle;
    const snapshot = await loadLocalBridgeFolderSnapshot({
      directory,
      trail: [{ name: folderPath, handle: directory }],
      includeNestedJpgs: true,
      storage,
      scanFolder: async () => ({ ...EMPTY_SCAN, jpgs: [rehearsal, show, finale] }),
    });

    const { ratings, colorLabels } = snapshot.marks;
    expect(snapshot.scan.jpgs.filter(({ id }) => matchesBridgeSelectionView(id, "selected", ratings, colorLabels))).toEqual([show, finale]);
    expect(snapshot.marksByName.ratings).toEqual({ "2. 본공연/A.JPG": 5 });
  });

  it("상위 보기에서 고친 표시를 하위 폴더에서 읽고 지운 표시를 다시 살리지 않는다", () => {
    const root = "JPG전체";
    const child = "JPG전체 / 2. 본공연";
    const nested = localPhoto(root, "2. 본공연/A.JPG");
    const direct = localPhoto(child, "A.JPG");
    const values = {
      "olivia-bridge:marks:JPG전체": JSON.stringify({ colorLabels: { [nested.id]: 7 } }),
    } as Record<string, string>;
    const storage = { ...storageWith(values), setItem: (key: string, value: string) => { values[key] = value; } };
    const aggregate = { jpgs: [nested] };
    const inside = { jpgs: [direct] };
    expect(readBridgeLocalFolderMarks(storage, child, inside).colorLabels).toEqual({ [direct.id]: 7 });

    saveBridgeLocalFolderMarks(storage, root, aggregate, { ratings: { [nested.id]: 5 }, ratingEdits: {}, colorLabels: {}, excludedIds: new Set() });
    expect(readBridgeLocalFolderMarks(storage, child, inside)).toMatchObject({ ratings: { [direct.id]: 5 }, colorLabels: {} });

    saveBridgeLocalFolderMarks(storage, child, inside, { ratings: {}, ratingEdits: {}, colorLabels: {}, excludedIds: new Set() });
    expect(readBridgeLocalFolderMarks(storage, root, aggregate)).toMatchObject({ ratings: {}, colorLabels: {} });
  });

  it("NAS 호출 결과를 현재 경로의 Bridge 사진 스냅샷으로 만든다", async () => {
    const thumbs = [{
        relativePath: "C1/A.JPG",
        name: "A.JPG",
        size: 100,
        lastModified: 200,
        dataUrl: "data:image/jpeg;base64,AA==",
    }];
    const loadThumbnails = vi.fn(async (_path: string, options?: { onPage?: (page: { folder: string; total: number; offset: number; received: number; thumbs: typeof thumbs }) => void }) => {
      options?.onPage?.({ folder: "root/JPG", total: 1, offset: 0, received: 1, thumbs });
      return { folder: "root/JPG", total: 1, thumbs };
    });
    const progress = vi.fn();
    const signal = new AbortController().signal;
    const snapshot = await loadRemoteBridgeFolderSnapshot({
      selection: { path: "root/JPG", displayPath: "NAS/root/JPG", rootName: "NAS" },
      storage: storageWith({ "olivia-bridge-selection-source:root/JPG": "adobe" }),
      loadThumbnails,
      signal,
      onProgress: progress,
    });

    expect(loadThumbnails).toHaveBeenCalledWith("root/JPG", expect.objectContaining({ signal, onPage: expect.any(Function) }));
    expect(snapshot.selectionSource).toBe("adobe");
    expect(snapshot.total).toBe(1);
    expect(snapshot.jpgs[0]).toMatchObject({
      id: "root/JPG:C1/A.JPG:100:200",
      relativeDirectory: "C1",
      relativePath: "C1/A.JPG",
    });
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ received: 1, total: 1 }));
  });
});
