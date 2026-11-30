import { describe, expect, it } from "vitest";
import { collectConfirmedJpgs } from "@/lib/selectMatch/folderScanner";

function file(name: string): FileSystemFileHandle {
  return {
    name,
    kind: "file",
    getFile() { throw new Error("확정 JPG를 찾을 때 파일 내용을 읽으면 안 됩니다."); },
  } as unknown as FileSystemFileHandle;
}

function directory(
  name: string,
  children: FileSystemHandle[],
  onRead?: () => void,
): FileSystemDirectoryHandle {
  return {
    name,
    kind: "directory",
    async *entries() {
      onRead?.();
      for (const child of children) yield [child.name, child];
    },
  } as unknown as FileSystemDirectoryHandle;
}

describe("confirmed Bridge JPG scan", () => {
  it("only visits subfolders named in the selected paths and counts found targets", async () => {
    const raw = directory("RAW", [], () => { throw new Error("unrelated directory was opened"); });
    const nonselected = directory("씬03", [], () => { throw new Error("unselected scene was opened"); });
    const first = directory("씬01", [file("R5K00001.JPG"), file("R5K00002.JPG")]);
    const second = directory("씬02", [file("R5K00001.JPG"), file("R5K00003.JPG")]);
    const jpgRoot = directory("JPG전체", [raw, first, second, nonselected]);
    const targets = new Set(["씬01/r5k00001", "씬02/r5k00003", "씬02/r5k99999"]);
    const counts: number[] = [];

    const result = await collectConfirmedJpgs(jpgRoot, targets, (count) => counts.push(count));

    expect(result.flatMap((scene) => scene.photos.map((photo) => photo.relativePath)))
      .toEqual(["씬01/R5K00001.JPG", "씬02/R5K00003.JPG"]);
    expect(counts).toEqual([1, 2]);
  });

  it("stops before opening later scene folders once the legacy name is found", async () => {
    const other = directory("나중 씬", [], () => { throw new Error("the scan should be complete"); });
    const jpgRoot = directory("JPG전체", [directory("씬", [file("R5K00001.JPG")]), other]);
    const result = await collectConfirmedJpgs(jpgRoot, new Set(["r5k00001"]), () => undefined);
    expect(result[0].photos[0].name).toBe("R5K00001.JPG");
  });

  it("propagates a folder permission error so the caller can retry", async () => {
    let denied = true;
    const root = directory("JPG전체", [file("R5K00001.JPG")], () => {
      if (denied) throw new DOMException("접근할 수 없습니다", "NotAllowedError");
    });
    const scan = () => collectConfirmedJpgs(root, new Set(["r5k00001"]), () => undefined);
    await expect(scan()).rejects.toThrow("접근할 수 없습니다");
    denied = false;
    await expect(scan()).resolves.toHaveLength(1);
  });
});
