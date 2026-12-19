import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { removeEmptyLegacyRawFolders } from "@/lib/person-select/node/rawMatchPaths";
import { executePersonSelectRawMatch } from "@/lib/person-select/node/rawMatchExecution";
import { normalizePersonSelectRawLabelNames, type PersonSelectRawMatchTarget } from "@/lib/person-select/rawMatch";
import { resolveDownloadSource } from "@/scripts/person-select-download";
import { resolveRawMatchSources } from "@/scripts/person-select-raw-match";

function target(id: string): PersonSelectRawMatchTarget {
  return {
    id, ownerId: id, ownerName: "고객" + id, originalFileName: "A.JPG",
    sourceRelPath: `고객${id}/A.JPG`, customerRating: 5, customerColorLabel: null,
    markSavedAt: null, markConflict: false,
  };
}

describe("person-select workers use verified originals", () => {
  it("looks up by image id, preserves the original owner in the match log and excludes unresolved JPGs", async () => {
    const choices = [target("1"), target("2"), target("3")];
    const { resolved, unresolved } = resolveRawMatchSources(choices, new Map([
      ["1", null], ["2", "moved/deep/A.JPG"],
    ]));
    expect(resolved).toEqual([{ ...choices[1], sourceRelPath: "moved/deep/A.JPG" }]);
    expect(choices[1].sourceRelPath).toBe("고객2/A.JPG");
    expect(unresolved.map(({ owner, reason }) => [owner, reason])).toEqual([
      ["고객1", "jpg_unresolved"], ["고객3", "jpg_unresolved"],
    ]);

    const operations: string[] = [];
    const result = await executePersonSelectRawMatch({
      targets: resolved, jpgRoot: "/shoot/JPG", shootingRoot: "/shoot", outputRoot: "/shoot/Selected_RAW",
      rawIndex: new Map([["a", [{ path: "/shoot/A.CR3", relPath: "A.CR3", name: "A.CR3", size: 42 }]]]),
      mode: "copy", rawMarkJobId: "test", labelNames: normalizePersonSelectRawLabelNames(undefined),
      dependencies: {
        readCaptureTime: async (file) => {
          operations.push(file);
          return { timestampMs: 10, dateTimeOriginal: "2026:12:01 10:00:00", subSecTimeOriginal: null, hasSubseconds: false };
        },
        createDirectory: async () => {},
        copyRaw: async ({ destinationDirectory }) => {
          operations.push(destinationDirectory);
          return { alreadyExisted: false };
        },
      },
    });
    expect(operations).toEqual(["/shoot/JPG/moved/deep/A.JPG", "/shoot/A.CR3", "/shoot/Selected_RAW"]);
    expect(result.matched).toMatchObject([{ name: "고객2", raw: "A.CR3" }]);
  });

  it("retires only empty folders from the same event's previous copy layout", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "olivia-flat-raw-"));
    try {
      const outputRoot = path.join(root, "Selected_RAW");
      await mkdir(outputRoot);
      for (const name of ["가0_람", "누리", "기타", "프로젝트"]) await mkdir(path.join(outputRoot, name));
      await symlink(path.join(outputRoot, "기타"), path.join(outputRoot, "링크"));
      await writeFile(path.join(outputRoot, "누리", "보정.ARW"), "retouch");
      const previous = { mode: "copy", eventId: "event", sourceRelativePath: "촬영/JPG", outputRelativePath: "Selected_RAW/<이름>" };
      const clean = (previousResult: unknown) => removeEmptyLegacyRawFolders({
        outputRoot, eventId: "event", sourcePath: "촬영/JPG".normalize("NFD"),
        previousResult, ownerNames: ["가0/람", "누리", "링크", ".", "..", "없는 폴더"],
      });
      const entries = async () => (await readdir(outputRoot)).map((name) => name.normalize("NFC")).sort();
      const initial = await entries();
      for (const other of [{ eventId: "other" }, { sourceRelativePath: "다른촬영/JPG" }, { mode: "mark" }, { outputRelativePath: "Selected_RAW" }]) {
        await clean({ ...previous, ...other });
        expect(await entries()).toEqual(initial);
      }
      await clean(previous);
      await clean(previous);
      expect(await entries()).toEqual(["기타", "누리", "링크", "프로젝트"].sort());
      await clean({ ...previous, outputRelativePath: "Selected_RAW/프로젝트" });
      expect(await entries()).toEqual(["기타", "누리", "링크"].sort());
      expect(await readdir(path.join(outputRoot, "누리"))).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("uses the moved location for JPGs and sibling RAWs but retains registered names in the archive", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "olivia-worker-paths-")));
    try {
      await mkdir(path.join(root, "moved"));
      await writeFile(path.join(root, "moved/A.JPG"), "jpg");
      await writeFile(path.join(root, "moved/A.CR3"), "raw");
      await expect(resolveDownloadSource(root, "moved/A.JPG", "registered.JPG", "jpg")).resolves.toEqual({
        source: path.join(root, "moved/A.JPG"), archiveName: "registered.JPG",
      });
      await expect(resolveDownloadSource(root, "moved/A.JPG", "registered.JPG", "raw")).resolves.toEqual({
        source: path.join(root, "moved/A.CR3"), archiveName: "registered.CR3",
      });
      await symlink(path.join(root, "moved/A.CR3"), path.join(root, "moved/B.CR3"));
      await expect(resolveDownloadSource(root, "moved/B.JPG", "B.JPG", "raw")).rejects.toThrow();
      await expect(resolveDownloadSource(root, "../A.JPG", "A.JPG", "jpg")).rejects.toThrow();
      await expect(resolveDownloadSource(root, null, "A.JPG", "jpg")).rejects.toThrow("JPG 원본");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
