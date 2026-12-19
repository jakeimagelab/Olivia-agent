import { describe, expect, it } from "vitest";

import { executePersonSelectRawMatch } from "@/lib/person-select/node/rawMatchExecution";
import { normalizePersonSelectRawLabelNames, type PersonSelectRawMatchTarget } from "@/lib/person-select/rawMatch";
import type { PersonSelectRawFile } from "@/lib/person-select/node/rawFileIndex";
import type { CaptureTime } from "@/lib/selectMatch/captureTime";

function capture(timestampMs: number): CaptureTime {
  return {
    timestampMs,
    dateTimeOriginal: "2026:11:13 10:00:00",
    subSecTimeOriginal: null,
    hasSubseconds: false,
  };
}

function target(overrides: Partial<PersonSelectRawMatchTarget> = {}): PersonSelectRawMatchTarget {
  return {
    id: "image-1",
    ownerId: "person-1",
    ownerName: "홍길동",
    originalFileName: "PHOTO_0001.JPG",
    sourceRelPath: "홍길동/PHOTO_0001.JPG",
    customerRating: 5,
    customerColorLabel: null,
    markSavedAt: null,
    markConflict: false,
    ...overrides,
  };
}

function raw(relPath: string, size = 10_000): PersonSelectRawFile {
  return {
    path: `/shoot/${relPath}`,
    relPath,
    name: "PHOTO_0001.CR2",
    size,
  };
}

describe("person select RAW match execution", () => {
  it("copies only the same-name RAW whose capture time matches", async () => {
    const right = raw("RAW/홍길동/PHOTO_0001.CR2");
    const wrong = raw("RAW/다른촬영/PHOTO_0001.CR2");
    const copied: string[] = [];
    const times = new Map([
      ["/shoot/JPG/홍길동/PHOTO_0001.JPG", capture(10_000)],
      [right.path, capture(10_500)],
      [wrong.path, capture(30_000)],
    ]);

    const result = await executePersonSelectRawMatch({
      targets: [target()],
      rawIndex: new Map([["photo_0001", [wrong, right]]]),
      jpgRoot: "/shoot/JPG",
      shootingRoot: "/shoot",
      outputRoot: "/shoot/Selected_RAW",
      mode: "copy",
      labelNames: normalizePersonSelectRawLabelNames(undefined),
      rawMarkJobId: "job-copy",
      dependencies: {
        readCaptureTime: async (filePath) => times.get(filePath) ?? null,
        createDirectory: async () => undefined,
        copyRaw: async ({ source }) => {
          copied.push(source);
          return { alreadyExisted: false };
        },
      },
    });

    expect(copied).toEqual([right.path]);
    expect(result.matched).toEqual([{
      name: "홍길동",
      jpg: "PHOTO_0001.JPG",
      raw: right.relPath,
      attributeVerified: true,
    }]);
    expect(result.reviewRequired).toEqual([]);
  });

  it("copies four customers' selections into one folder and reuses the verified files on retry", async () => {
    const choices = Array.from({ length: 12 }, (_, index) => {
      const owner = `고객${Math.floor(index / 3) + 1}`;
      const stem = `PHOTO_${index + 1}`;
      return target({
        id: stem, ownerId: owner, ownerName: owner, originalFileName: `${stem}.JPG`,
        sourceRelPath: `${owner}/셔츠/${stem}.JPG`,
      });
    });
    const rawIndex = new Map(choices.map((choice) => {
      const name = `${choice.id}.ARW`;
      return [choice.id.toLowerCase(), [{ ...raw(`카메라/${name}`), name }]];
    }));
    const folders: string[] = [];
    const files = new Set<string>();
    const run = () => executePersonSelectRawMatch({
      targets: choices, rawIndex, jpgRoot: "/shoot/JPG", shootingRoot: "/shoot",
      outputRoot: "/shoot/Selected_RAW", mode: "copy", rawMarkJobId: "flat-copy",
      labelNames: normalizePersonSelectRawLabelNames(undefined),
      dependencies: {
        readCaptureTime: async () => capture(10_000),
        createDirectory: async (directory) => { folders.push(directory); },
        copyRaw: async ({ source, destinationDirectory, move, verifyContents }) => {
          expect(move).toBe(false);
          expect(verifyContents).toBe(true);
          const destination = `${destinationDirectory}/${source.split("/").at(-1)}`;
          const alreadyExisted = files.has(destination);
          files.add(destination);
          return { alreadyExisted };
        },
      },
    });

    const first = await run();
    expect(folders).toEqual(["/shoot/Selected_RAW"]);
    expect([...files]).toEqual(choices.map(({ id }) => `/shoot/Selected_RAW/${id}.ARW`));
    const records = choices.map(({ id, ownerName, originalFileName }) => ({
      name: ownerName, jpg: originalFileName, raw: `카메라/${id}.ARW`,
    }));
    expect(first.matched).toMatchObject(records);
    const retry = await run();
    expect(retry.matched).toHaveLength(0);
    expect(retry.alreadyCopied).toEqual(records);
    expect(retry.reviewRequired).toEqual([]);
  });

  it("marks every identical RAW copy but counts the selected photo once", async () => {
    const first = raw("RAW/원본/PHOTO_0001.CR2");
    const duplicate = raw("RAW/백업/PHOTO_0001.CR2");
    const marked: string[] = [];
    const times = new Map([
      ["/shoot/JPG/홍길동/PHOTO_0001.JPG", capture(10_000)],
      [first.path, capture(10_000)],
      [duplicate.path, capture(10_000)],
    ]);

    const result = await executePersonSelectRawMatch({
      targets: [target({ customerColorLabel: 6 })],
      rawIndex: new Map([["photo_0001", [first, duplicate]]]),
      jpgRoot: "/shoot/JPG",
      shootingRoot: "/shoot",
      outputRoot: "/shoot/Selected_RAW",
      mode: "mark",
      labelNames: normalizePersonSelectRawLabelNames(undefined),
      rawMarkJobId: "job-mark",
      dependencies: {
        readCaptureTime: async (filePath) => times.get(filePath) ?? null,
        markRawSidecar: async ({ raw: candidate }) => {
          marked.push(candidate.relPath);
          return {
            rawPath: candidate.relPath,
            sidecarPath: `${candidate.relPath}.xmp`,
            created: true,
          };
        },
      },
    });

    expect(marked).toEqual([first.relPath, duplicate.relPath]);
    expect(result.markedSidecars).toHaveLength(2);
    expect(result.ratingCount).toBe(1);
    expect(result.colorCount).toBe(1);
  });

  it("reports a non-overwritable destination as a conflict requiring review", async () => {
    const candidate = raw("RAW/홍길동/PHOTO_0001.CR2");
    const times = new Map([
      ["/shoot/JPG/홍길동/PHOTO_0001.JPG", capture(10_000)],
      [candidate.path, capture(10_000)],
    ]);

    const result = await executePersonSelectRawMatch({
      targets: [target()],
      rawIndex: new Map([["photo_0001", [candidate]]]),
      jpgRoot: "/shoot/JPG",
      shootingRoot: "/shoot",
      outputRoot: "/shoot/Selected_RAW",
      mode: "copy",
      labelNames: normalizePersonSelectRawLabelNames(undefined),
      rawMarkJobId: "job-conflict",
      dependencies: {
        readCaptureTime: async (filePath) => times.get(filePath) ?? null,
        createDirectory: async () => undefined,
        copyRaw: async () => { throw new Error("같은 이름이 있어 덮어쓰지 않음"); },
      },
    });

    expect(result.conflicts).toEqual([{ name: "홍길동", raw: "PHOTO_0001.CR2" }]);
    expect(result.copyFailures).toEqual([]);
    expect(result.reviewRequired).toHaveLength(1);
    expect(result.reviewRequired[0]).toMatchObject({
      owner: "홍길동",
      jpg: "PHOTO_0001.JPG",
      reason: "conflict",
    });
    expect(result.reviewRequired[0]).not.toHaveProperty("stage");
  });

  it("keeps a missing capture time out of copy operations", async () => {
    const candidate = raw("RAW/홍길동/PHOTO_0001.CR2");
    const copyRaw = async () => ({ alreadyExisted: false });

    const result = await executePersonSelectRawMatch({
      targets: [target()],
      rawIndex: new Map([["photo_0001", [candidate]]]),
      jpgRoot: "/shoot/JPG",
      shootingRoot: "/shoot",
      outputRoot: "/shoot/Selected_RAW",
      mode: "copy",
      labelNames: normalizePersonSelectRawLabelNames(undefined),
      rawMarkJobId: "job-missing-time",
      dependencies: {
        readCaptureTime: async () => null,
        createDirectory: async () => undefined,
        copyRaw,
      },
    });

    expect(result.missingTime).toHaveLength(1);
    expect(result.matched).toEqual([]);
    expect(result.reviewRequired[0]).toMatchObject({ reason: "missing_time" });
  });
});
