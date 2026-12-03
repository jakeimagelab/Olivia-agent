import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { parseCaptureTime } from "@/lib/selectMatch/captureTime";
import * as fileAttributes from "@/lib/selectMatch/node/rawMatchFileAttributes";
import { executeRemoteBridgeRawMatch } from "@/lib/selectMatch/node/remoteBridgeRawMatch";

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];

function makeTiff(date = "2026:11:16 12:19:06", subsec = "250"): ArrayBuffer {
  const buffer = new ArrayBuffer(96);
  const view = new DataView(buffer);
  const encoder = new TextEncoder();
  view.setUint16(0, 0x4949, false);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, 1, true);
  view.setUint16(10, 0x8769, true);
  view.setUint16(12, 4, true);
  view.setUint32(14, 1, true);
  view.setUint32(18, 26, true);
  view.setUint32(22, 0, true);
  view.setUint16(26, 2, true);
  view.setUint16(28, 0x9003, true);
  view.setUint16(30, 2, true);
  view.setUint32(32, 20, true);
  view.setUint32(36, 58, true);
  view.setUint16(40, 0x9291, true);
  view.setUint16(42, 2, true);
  view.setUint32(44, subsec.length + 1, true);
  for (const [index, value] of encoder.encode(`${subsec}\0`).entries()) view.setUint8(48 + index, value);
  view.setUint32(52, 0, true);
  for (const [index, value] of encoder.encode(`${date}\0`).entries()) view.setUint8(58 + index, value);
  return buffer;
}

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "olivia-local-nas-match-"));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe.runIf(process.platform === "darwin")("로컬 JPG 셀렉 → NAS RAW 워커 실행", () => {
  it("로컬 JPG 경로 없이 선택한 NAS 촬영 폴더의 RAW만 Selected_RAW에 복사한다", async () => {
    const allowedRoot = await temporaryRoot();
    const projectRoot = path.join(allowedRoot, "1116_프로젝트");
    const rawDirectory = path.join(projectRoot, "RAW");
    await mkdir(rawDirectory, { recursive: true });
    const rawBuffer = makeTiff();
    await writeFile(path.join(rawDirectory, "A.CR2"), new Uint8Array(rawBuffer));
    const captureTimeMs = parseCaptureTime(rawBuffer)?.timestampMs;
    expect(captureTimeMs).toBeTypeOf("number");

    const previousRoots = process.env.OLIVIA_PERSON_SELECT_ROOTS;
    const previousSourceRoot = process.env.SOURCE_ROOT;
    process.env.OLIVIA_PERSON_SELECT_ROOTS = JSON.stringify([allowedRoot]);
    process.env.SOURCE_ROOT = allowedRoot;
    try {
      const result = await executeRemoteBridgeRawMatch({
        projectRoot: {
          projectKey: "root-0/1116_프로젝트",
          folderName: "1116_프로젝트",
          relativePath: "root-0/1116_프로젝트",
          kind: "raw",
        },
        selectedJpgs: [{
          name: "A.JPG",
          relativePath: "도수치료/A.JPG",
          size: 1234,
          captureTimeMs: captureTimeMs ?? null,
        }],
        moveJpgs: false,
        openOutput: false,
      });

      expect(result).toMatchObject({
        selected: 1,
        confirmed: 1,
        copied: 1,
        jpgMoved: 0,
        xmpMoved: 0,
        deliveredDir: "",
        needsReview: 0,
      });
      expect(await readFile(path.join(projectRoot, "Selected_RAW", "A.CR2"))).toEqual(Buffer.from(rawBuffer));
    } finally {
      if (previousRoots === undefined) delete process.env.OLIVIA_PERSON_SELECT_ROOTS;
      else process.env.OLIVIA_PERSON_SELECT_ROOTS = previousRoots;
      if (previousSourceRoot === undefined) delete process.env.SOURCE_ROOT;
      else process.env.SOURCE_ROOT = previousSourceRoot;
    }
  });

  it.each([false, true])("복사본의 격리 속성은 SHA-256 일치 시에만 허용한다 (내용 손상 %s)", async (corrupt) => {
    const root = await realpath(await temporaryRoot());
    const project = "RAID 촬영";
    const projectRoot = path.join(root, project);
    const output = path.join(projectRoot, "Selected_RAW");
    const source = path.join(projectRoot, "A.CR3");
    const destination = path.join(output, "A.CR3");
    const raw = Buffer.from(makeTiff());
    await mkdir(projectRoot);
    await writeFile(source, raw);

    vi.stubEnv("OLIVIA_PERSON_SELECT_ROOTS", JSON.stringify([root]));
    const readSnapshot = fileAttributes.readFileAttributeSnapshot;
    const snapshots = vi.spyOn(fileAttributes, "readFileAttributeSnapshot").mockImplementation(async (filePath) => {
      if (path.dirname(filePath) !== output) return readSnapshot(filePath);
      const temporary = path.basename(filePath).startsWith(".olivia-copy-");
      if (temporary) {
        await execFileAsync("/usr/bin/xattr", ["-w", "com.apple.quarantine", "0081;00000000;Olivia Test;", filePath]);
      }
      const attributes = await readSnapshot(filePath);
      if (temporary && corrupt) {
        const differentBytes = Buffer.from(raw);
        differentBytes[0] ^= 0xff;
        await writeFile(filePath, differentBytes);
      }
      return { ...attributes, birthtimeSeconds: attributes.birthtimeSeconds + 3_600 };
    });

    try {
      const execute = () => executeRemoteBridgeRawMatch({
        moveJpgs: false,
        projectRoot: { projectKey: project, folderName: project, relativePath: `root-0/${project}`, kind: "raw" },
        selectedJpgs: [{
          name: "A.JPG", relativePath: "JPG전체/A.JPG", size: 100,
          captureTimeMs: parseCaptureTime(makeTiff())?.timestampMs ?? null,
        }],
      });

      const result = await execute();
      expect(await readFile(source)).toEqual(raw);
      expect((await readSnapshot(source)).xattrs["com.apple.quarantine"]).toBeUndefined();
      if (corrupt) {
        expect(result).toMatchObject({ copied: 0, failed: 1, failures: [{ stage: "raw_copy", error: "복사본 SHA-256 불일치" }] });
        await expect(readFile(destination)).rejects.toMatchObject({ code: "ENOENT" });
      } else {
        expect(result).toMatchObject({ copied: 1, failed: 0 });
        expect(await readFile(destination)).toEqual(raw);
        expect((await readSnapshot(destination)).xattrs["com.apple.quarantine"]).toBeDefined();
        expect(await readFile(path.join(output, "_match_log.csv"), "utf8")).toContain("복사본 격리 속성 유지 · 파일 내용 SHA-256 일치");
        expect(await execute()).toMatchObject({ copied: 0, alreadyCopied: 1, failed: 0 });
      }
    } finally {
      snapshots.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});

it.runIf(process.platform === "darwin")("copies RAW+JPG candidates once, skips output/JPG/delivery folders and lists partial failures", async () => {
  const root = await temporaryRoot();
  const project = "1118_프로젝트";
  const projectRoot = path.join(root, project);
  const folders = ["RAW+JPG", "두 번째 카드", "JPG전체", "2차보정본"];
  await Promise.all(folders.map((folder) => mkdir(path.join(projectRoot, folder), { recursive: true })));
  const raw = Buffer.from(makeTiff());
  const files = {
    "RAW+JPG/A.CR2": raw,
    "RAW+JPG/B.CR2": raw,
    "JPG전체/B.CR2": raw,
    "JPG전체/M1.CR2": raw,
    "2차보정본/M2.CR2": raw,
    "RAW+JPG/D.CR2": raw,
    "두 번째 카드/D.CR2": raw,
  };
  await Promise.all(Object.entries(files).map(([file, bytes]) => writeFile(path.join(projectRoot, file), bytes)));

  const previousRoots = process.env.OLIVIA_PERSON_SELECT_ROOTS;
  process.env.OLIVIA_PERSON_SELECT_ROOTS = JSON.stringify([root]);
  try {
    const captureTimeMs = parseCaptureTime(makeTiff())?.timestampMs ?? null;
    const execute = () => executeRemoteBridgeRawMatch({
      moveJpgs: false,
      projectRoot: { projectKey: project, folderName: project, relativePath: `root-0/${project}`, kind: "raw" },
      selectedJpgs: ["A", "B", "M1", "M2", "D"].map((name) => ({
        name: `${name}.JPG`,
        relativePath: `씬/${name}.JPG`,
        size: 500,
        captureTimeMs: name === "A" ? captureTimeMs : null,
      })),
    });

    const first = await execute();
    expect(first).toMatchObject({ copied: 2, alreadyCopied: 0, needsReview: 3, jpgMoved: 0, xmpMoved: 0 });
    expect(first.failures.map((failure) => [failure.fileName, failure.error])).toEqual([
      ["M1.JPG", "같은 파일명의 RAW 없음"],
      ["M2.JPG", "같은 파일명의 RAW 없음"],
      ["D.JPG", "JPG 촬영시각 없음 · 같은 파일명의 RAW 후보 여러 개"],
    ]);
    expect(first.warnings).toEqual([{ fileName: "B.JPG", warning: "촬영시각 없이 파일명으로 확정" }]);
    expect(await readFile(path.join(first.outputDir, "_match_log.csv"), "utf8")).toContain("M2.JPG");
    expect(await readFile(path.join(projectRoot, "RAW+JPG/B.CR2"))).toEqual(await readFile(path.join(first.outputDir, "B.CR2")));
    expect(await execute()).toMatchObject({ copied: 0, alreadyCopied: 2, needsReview: 3 });
  } finally {
    if (previousRoots === undefined) delete process.env.OLIVIA_PERSON_SELECT_ROOTS;
    else process.env.OLIVIA_PERSON_SELECT_ROOTS = previousRoots;
  }
});
