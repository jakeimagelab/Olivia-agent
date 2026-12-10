import { afterEach, describe, expect, it, vi } from "vitest";

import * as sources from "@/lib/photo-bridge/standalonePhotoSources";
import { parseStandaloneRawNames, prepareStandaloneRawCopy } from "@/lib/photo-bridge/standaloneRawCopy";

afterEach(() => vi.restoreAllMocks());

describe("standalone RAW input by filename", () => {
  it("deduplicates JPG and RAW names, preserves stems with periods, and normalizes Unicode", () => {
    const names = parseStandaloneRawNames(" R5K05250.JPG, r5k05250.CR3\r\nDSC00909\n촬영.JPEG\n" + "촬영".normalize("NFD") + "\nDSC.001\n");
    expect([...names]).toEqual([
      ["r5k05250", "R5K05250.JPG"],
      ["dsc00909", "DSC00909"],
      ["촬영", "촬영.JPEG"],
      ["dsc.001", "DSC.001"],
    ]);
  });

  it("reports ambiguous and absent NAS JPGs, preserving the verified path of each unique match", async () => {
    const nasPath = "root-0/1210_테스트/JPG전체";
    const scan = vi.spyOn(sources, "listStandaloneNasJpgs").mockResolvedValue([
      { name: "R5K05250.JPG", path: "R5/R5K05250.JPG", size: 100 },
      { name: "DSC00909.jpg", path: "A/DSC00909.jpg", size: 200 },
      { name: "DSC00909.JPG", path: "B/DSC00909.JPG", size: 300 },
      { name: "DSC01219.jpg", path: "B/DSC01219.jpg", size: 400 },
    ]);
    const signal = new AbortController().signal;
    const { payload, jpgIssues } = await prepareStandaloneRawCopy({
      root: null, selection: null, whole: false, nasPath, signal,
      names: parseStandaloneRawNames("r5k05250.CR3\nDSC00909\nDSC05499"),
    });
    expect(scan).toHaveBeenCalledWith(nasPath, signal);
    expect(payload.selectedJpgs).toEqual([
      { name: "R5K05250.JPG", relativePath: "R5/R5K05250.JPG", size: 100, captureTimeMs: null },
    ]);
    expect(jpgIssues).toMatchObject([
      { kind: "duplicate", fileName: "DSC00909", detail: "A/DSC00909.jpg · B/DSC00909.JPG" },
      { kind: "missing", fileName: "DSC05499" },
    ]);
  });

  it("reads local bytes only for unique requested JPGs and leaves unmatched requests empty", async () => {
    const root = {} as FileSystemDirectoryHandle;
    const readMatching = vi.fn(async () => new File(["jpg"], "R5K05250.JPG"));
    const readOther = vi.fn();
    const scan = vi.spyOn(sources, "listStandaloneLocalJpgs").mockResolvedValue([
      { name: "R5K05250.JPG", path: "R5/R5K05250.JPG", parent: root, handle: { getFile: readMatching } as unknown as FileSystemFileHandle },
      { name: "DSC00909.JPG", path: "A/DSC00909.JPG", parent: root, handle: { getFile: readOther } as unknown as FileSystemFileHandle },
    ]);
    const scope = { root, localPath: "/Volumes/test/1210_테스트/JPG전체", selection: null, whole: false };
    const matched = await prepareStandaloneRawCopy({ ...scope, names: parseStandaloneRawNames("R5K05250") });
    expect(matched.payload.sourceKind).toBe("local");
    expect(matched.payload.selectedJpgs).toMatchObject([{ relativePath: "R5/R5K05250.JPG", size: 3 }]);
    expect(matched.jpgIssues).toEqual([]);
    const missing = await prepareStandaloneRawCopy({ ...scope, names: parseStandaloneRawNames("DSC01219") });
    expect(missing.payload.selectedJpgs).toEqual([]);
    expect(missing.jpgIssues).toMatchObject([{ kind: "missing", fileName: "DSC01219" }]);
    expect(scan).toHaveBeenCalledWith(root);
    expect(readMatching).toHaveBeenCalledTimes(1);
    expect(readOther).not.toHaveBeenCalled();
  });

  it("routes a local folder with a NAS link through the NAS inventory", async () => {
    const nasPath = "root-0/Projects/2026/1118_자람한방/JPG전체";
    const localScan = vi.spyOn(sources, "listStandaloneLocalJpgs");
    vi.spyOn(sources, "listStandaloneNasJpgs").mockResolvedValue([{ path: "카메라/R5K05250.JPG", name: "R5K05250.JPG", size: 2048 }]);
    const { payload } = await prepareStandaloneRawCopy({
      nasPath, localPath: "1118_자람한방/JPG전체", root: null, selection: null, whole: true,
    });
    expect(payload).toMatchObject({ sourceKind: "nas", jpgRoot: { relativePath: nasPath }, selectedJpgs: [{ relativePath: "카메라/R5K05250.JPG", size: 2048 }] });
    expect(localScan).not.toHaveBeenCalled();
  });
});
