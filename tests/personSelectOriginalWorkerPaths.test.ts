import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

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
  it("looks up by image id, preserves the original owner for output and excludes unresolved JPGs", async () => {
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
    expect(operations).toEqual(["/shoot/JPG/moved/deep/A.JPG", "/shoot/A.CR3", "/shoot/Selected_RAW/고객2"]);
    expect(result.matched).toHaveLength(1);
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
