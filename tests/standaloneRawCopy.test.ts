import { describe, expect, it, vi } from "vitest";

import * as captureTime from "@/lib/selectMatch/captureTimeReader";
import { addDuplicateJpgTimes, parseStandaloneRawNames, prepareStandaloneRawCopy, shootFolder, standaloneRawMatchFiles } from "@/lib/photo-bridge/standaloneRawCopy";

const directory = { sourceKind: "nas" as const, path: "/Volumes/Workstation(M.2SSD)/1118_자람한방", includeSubfolders: true };

describe("standalone RAW matching by filename", () => {
  it("splits spaces, commas and newlines, preserving quoted names, dotted stems and Unicode", () => {
    const names = parseStandaloneRawNames(' R5K05250.JPG r5k05250.CR3, DSC00909\n촬영.JPEG\n' + "촬영".normalize("NFD") + '\nDSC.001 "박 선생님.JPG"');
    expect([...names]).toEqual([
      ["r5k05250", "R5K05250.JPG"],
      ["dsc00909", "DSC00909"],
      ["촬영", "촬영.JPEG"],
      ["dsc.001", "DSC.001"],
      ["박 선생님", "박 선생님.JPG"],
    ]);
  });

  it("uses selected paths as references without requiring file sizes or JPG access", () => {
    const files = standaloneRawMatchFiles(["사진/R5K05250.JPG", "다른 카드/DSC.001.jpeg"]);
    const payload = prepareStandaloneRawCopy(directory, files, "root-0/1118_자람한방/JPG전체");
    expect(payload).toEqual({
      sourceKind: "nas", rawSearch: { path: directory.path, includeSubfolders: true },
      files: [{ name: "R5K05250", relativePath: "사진/R5K05250.JPG" }, { name: "DSC.001", relativePath: "다른 카드/DSC.001.jpeg" }],
      jpgFolder: "root-0/1118_자람한방/JPG전체",
    });
  });

  it("accepts pasted names when there are no JPGs or known paths", () => {
    const files = standaloneRawMatchFiles([], parseStandaloneRawNames("R5K05250.JPG DSC00909.CR3"));
    const payload = prepareStandaloneRawCopy({ ...directory, sourceKind: "local" }, files, "not available on this Mac");
    expect(payload).toMatchObject({ sourceKind: "local", files: [{ name: "R5K05250" }, { name: "DSC00909" }] });
    expect(payload).not.toHaveProperty("jpgFolder");
    expect(payload.files[0]).not.toHaveProperty("relativePath");
  });

  it("reads browser JPG capture times only after the worker reports ambiguous names", async () => {
    const camera = vi.spyOn(captureTime, "readJpgCaptureTime").mockResolvedValue({
      timestampMs: 1234, dateTimeOriginal: "2026:11:18 12:00:00", subSecTimeOriginal: null, hasSubseconds: false,
    });
    const getFileHandle = vi.fn(async (name: string) => ({
      name, getFile: async () => new File(["Exif"], name),
    }));
    try {
      const payload = prepareStandaloneRawCopy(directory, standaloneRawMatchFiles(["A.JPG", "B.JPG"]));
      const result = await addDuplicateJpgTimes(payload, [
        { kind: "duplicate", fileName: "B", relativePath: "B.JPG", detail: "RAW/B.NEF · 두번째/B.NEF" },
      ], { getFileHandle } as unknown as FileSystemDirectoryHandle, new AbortController().signal);
      expect(getFileHandle).toHaveBeenCalledExactlyOnceWith("B.JPG");
      expect(result.files).toEqual([{ name: "A", relativePath: "A.JPG" }, { name: "B", relativePath: "B.JPG", captureTimeMs: 1234 }]);
      expect(camera).toHaveBeenCalledOnce();
    } finally {
      camera.mockRestore();
    }
  });

  it("suggests the session folder without putting it in a RAW job", () => {
    expect(shootFolder("root-0/Projects/2026/1118_자람한방/JPG전체/R5")).toBe("root-0/Projects/2026/1118_자람한방");
    expect(shootFolder("외장 SSD/웨딩/JPG전체")).toBe("외장 SSD/웨딩");
    expect(shootFolder()).toBe("");
  });
});
