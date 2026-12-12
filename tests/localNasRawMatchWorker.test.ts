import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it, vi } from "vitest";

import { parseCaptureTime } from "@/lib/selectMatch/captureTime";
import * as fileAttributes from "@/lib/selectMatch/node/rawMatchFileAttributes";
import { executeRemoteBridgeRawMatch } from "@/lib/selectMatch/node/remoteBridgeRawMatch";
import { executeBridgeRawCopy } from "@/lib/selectMatch/node/bridgeRawCopy";
import { listBridgeRawSearchFolders, resolveBridgeRawSearchDirectory } from "@/lib/selectMatch/node/bridgeRawSearchFolders";
import { normalizeCheckedBridgeRawCopyRequestPayload } from "@/lib/remote-jobs/bridgeRawMatchRequestPayload";
import type { BridgeRawCopyPayload, BridgeRawSearchPayload, CheckedBridgeRawCopyPayload } from "@/lib/selectMatch/bridgeRawCopyTypes";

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

describe("RAW matching in an explicitly selected worker folder", () => {
  async function fixture() {
    const root = await realpath(await temporaryRoot());
    const studio = path.join(root, "Workstation(M.2SSD)");
    const rawDirectory = path.join(studio, "1118_자람한방");
    const agent = path.join(root, "Agentstation(M.2SSD)", "JPG전체");
    await Promise.all([mkdir(rawDirectory, { recursive: true }), mkdir(agent, { recursive: true })]);
    vi.stubEnv("SOURCE_ROOT", studio);
    vi.stubEnv("OLIVIA_PERSON_SELECT_ROOTS", JSON.stringify([studio, path.dirname(agent)]));
    const scope: BridgeRawSearchPayload = {
      sourceKind: "nas", rawSearch: { path: rawDirectory, includeSubfolders: true }, files: [],
    };
    return { rawDirectory, studio, agent, scope };
  }

  function run(scope: BridgeRawSearchPayload, checked: { mode: "preview" } | { mode: "copy"; previewKey: string }, outputFolder = "Selected_RAW") {
    const payload = normalizeCheckedBridgeRawCopyRequestPayload({
      ...scope, ...checked, outputFolder,
    }) as CheckedBridgeRawCopyPayload;
    return executeBridgeRawCopy(payload, {}, payload);
  }

  afterEach(() => vi.unstubAllEnvs());

  it.runIf(process.platform === "darwin")("copies 11 RAWs and the XMP from Workstation using filenames alone", async () => {
    const { rawDirectory, agent, scope } = await fixture();
    const card = path.join(rawDirectory, "카메라");
    await mkdir(card);
    const names = Array.from({ length: 11 }, (_, i) => "R5K" + String(5250 + i).padStart(5, "0"));
    const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    await Promise.all(names.map((name) => writeFile(path.join(card, name + ".Cr3"), "RAW " + name)));
    await writeFile(path.join(agent, names[0] + ".JPG"), jpg);
    await writeFile(path.join(card, names[0] + ".xmp"), "XMP");
    scope.files = names.map((name, i) => i === 0 ? { name, relativePath: name + ".JPG" } : { name });

    const preview = await run(scope, { mode: "preview" });
    expect(preview).toMatchObject({ missing: 0, duplicates: 0, preview: { found: 11 }, outputDir: path.join(rawDirectory, "Selected_RAW") });
    expect(preview.preview?.files).toHaveLength(11);
    const done = await run(scope, { mode: "copy", previewKey: preview.preview!.key });
    expect(done).toMatchObject({ copied: 11, alreadyCopied: 0, failed: 0 });
    const output = path.join(rawDirectory, "Selected_RAW");
    expect((await readdir(output))).toHaveLength(12);
    expect(await readFile(path.join(output, names[0] + ".xmp"), "utf8")).toBe("XMP");
    expect(await readFile(path.join(card, names[0] + ".Cr3"), "utf8")).toBe("RAW " + names[0]);
    expect(await readFile(path.join(agent, names[0] + ".JPG"))).toEqual(jpg);
    const again = await run(scope, { mode: "preview" });
    expect(again).toMatchObject({ alreadyCopied: 11, preview: { found: 0 } });
    expect(again.preview?.files?.every(({ alreadyCopied }) => alreadyCopied)).toBe(true);
  });

  it.runIf(process.platform === "darwin")("copies verified RAW and XMP when macOS gives the copies different provenance", async () => {
    const { rawDirectory, scope } = await fixture();
    const output = path.join(rawDirectory, "Selected_RAW");
    const rawName = "R5K07994.CR3";
    const xmpName = "R5K07994.xmp";
    await Promise.all([
      writeFile(path.join(rawDirectory, rawName), "raw photo"),
      writeFile(path.join(rawDirectory, xmpName), "companion metadata"),
    ]);
    scope.files = [{ name: "R5K07994" }];

    const readSnapshot = fileAttributes.readFileAttributeSnapshot;
    const snapshots = vi.spyOn(fileAttributes, "readFileAttributeSnapshot").mockImplementation(async (filePath) => {
      const snapshot = await readSnapshot(filePath);
      return {
        ...snapshot,
        xattrs: { ...snapshot.xattrs, "com.apple.provenance": path.dirname(filePath) === output ? "02" : "01" },
      };
    });
    try {
      const preview = await run(scope, { mode: "preview" });
      expect(preview.preview?.found).toBe(1);
      const result = await run(scope, { mode: "copy", previewKey: preview.preview!.key });
      expect(result).toMatchObject({ copied: 1, failed: 0 });
      for (const name of [rawName, xmpName]) {
        expect(await readFile(path.join(output, name))).toEqual(await readFile(path.join(rawDirectory, name)));
      }
      const retry = await run(scope, { mode: "preview" });
      expect(retry).toMatchObject({ alreadyCopied: 1, failed: 0 });
    } finally {
      snapshots.mockRestore();
    }
  });

  it("reads a known JPG capture time only to distinguish matching RAW candidates", async () => {
    const { rawDirectory, agent, scope } = await fixture();
    const matching = Buffer.from(makeTiff("2026:11:18 12:00:00"));
    const other = Buffer.from(makeTiff("2026:11:18 12:10:00"));
    await mkdir(path.join(rawDirectory, "두번째"));
    await writeFile(path.join(rawDirectory, "A.CR3"), other);
    await writeFile(path.join(rawDirectory, "두번째", "A.CR3"), matching);
    await writeFile(path.join(agent, "A.JPG"), matching);
    scope.files = [{ name: "A", relativePath: "A.JPG" }];

    const noReference = await run(scope, { mode: "preview" });
    expect(noReference).toMatchObject({ duplicates: 1, preview: { found: 0 },
      issues: [{ kind: "duplicate", detail: "A.CR3 · 두번째/A.CR3" }] });
    scope.jpgFolder = "root-1/JPG전체";
    const preview = await run(scope, { mode: "preview" });
    expect(preview).toMatchObject({ duplicates: 0, preview: { found: 1, files: [{ relativePath: "두번째/A.CR3" }] } });
    await writeFile(path.join(rawDirectory, "A.CR3"), matching);
    const ambiguous = await run(scope, { mode: "preview" });
    expect(ambiguous).toMatchObject({ duplicates: 1, preview: { found: 0 } });
    await expect(run(scope, { mode: "copy", previewKey: preview.preview!.key })).rejects.toThrow("미리 확인한 뒤");
  });

  it("skips hidden/output folders and respects the subfolder switch and output name", async () => {
    const { rawDirectory, scope } = await fixture();
    scope.files = ["A", "B", "C", "D", "E"].map((name) => ({ name }));
    for (const folder of [".cache", "SELECTED_RAW2", "보정용 RAW", "일반 폴더"]) await mkdir(path.join(rawDirectory, folder));
    await Promise.all([
      writeFile(path.join(rawDirectory, ".cache", "A.ARW"), "hidden"),
      writeFile(path.join(rawDirectory, "SELECTED_RAW2", "B.DNG"), "already processed"),
      writeFile(path.join(rawDirectory, "보정용 RAW", "C.RAF"), "current output"),
      writeFile(path.join(rawDirectory, "일반 폴더", "D.NEF"), "nested"),
      writeFile(path.join(rawDirectory, "E.Cr2"), "direct"),
    ]);
    const recursive = await run(scope, { mode: "preview" }, "보정용 RAW");
    expect(recursive).toMatchObject({ missing: 3, preview: { found: 2 } });
    scope.rawSearch.includeSubfolders = false;
    const flat = await run(scope, { mode: "preview" }, "보정용 RAW");
    expect(flat).toMatchObject({ missing: 4, preview: { found: 1, files: [{ relativePath: "E.Cr2" }] } });
    expect(() => run(scope, { mode: "preview" }, "대상/Selected_RAW")).toThrow("이름만");
  });

  it("returns the exact worker directory and rejects paths outside the allowed storage", async () => {
    const { studio, rawDirectory, agent } = await fixture();
    const root = await listBridgeRawSearchFolders("");
    const storage = root.entries.find(({ workerPath }) => workerPath === studio)!;
    const folders = await listBridgeRawSearchFolders(storage.path);
    const selected = folders.entries.find(({ workerPath }) => workerPath === rawDirectory)!;
    expect(selected).toMatchObject({ name: "1118_자람한방", workerPath: rawDirectory });
    expect(await resolveBridgeRawSearchDirectory(selected.workerPath)).toBe(rawDirectory);
    await symlink(agent, path.join(studio, "다른경로"));
    await expect(resolveBridgeRawSearchDirectory(path.join(studio, "다른경로"))).rejects.toThrow();
    await expect(resolveBridgeRawSearchDirectory(temporaryRoots.at(-1)!)).rejects.toThrow("밖");
  });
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

describe.runIf(process.platform === "darwin")("Bridge RAW 복사", () => {
  it.each(["local", "nas"] as const)("상위와 하위 폴더에서 촬영시각을 확인하고 RAW와 XMP를 보존한다 (%s)", async (sourceKind) => {
    const root = await realpath(await temporaryRoot());
    const shoot = path.join(root, "1116_촬영");
    const jpgRoot = path.join(shoot, "JPG전체");
    const output = path.join(shoot, "Selected_RAW");
    const rawData = Buffer.from(makeTiff());
    const timestamp = parseCaptureTime(makeTiff())?.timestampMs ?? null;
    await Promise.all(["JPG전체/카메라", "RAW/카드", "다른 카드", "Selected_RAW"].map((folder) => mkdir(path.join(shoot, folder), { recursive: true })));
    const files = ["R5K05250", "R5K05499", "DSC00909", ...Array.from({ length: 14 }, (_, i) => `IMG_${i}`)];
    await Promise.all(files.flatMap((name) => [
      writeFile(path.join(jpgRoot, `${name}.JPG`), rawData),
      writeFile(path.join(shoot, name === "R5K05250" ? `${name}.cr3` : `RAW/카드/${name}.ARW`), rawData),
    ]));
    const direct = path.join(shoot, "R5K05250.cr3");
    const sidecar = path.join(shoot, "R5K05250.xmp");
    await writeFile(sidecar, "Adobe XMP fixture");
    await utimes(direct, 1_750_000_000, 1_750_000_000);
    await execFileAsync("/usr/bin/xattr", ["-w", "com.olivia.rawCopyFixture", "attribute", direct]);
    await writeFile(path.join(shoot, "다른 카드/R5K05250.ARW"), Buffer.from(makeTiff("2026:11:16 12:20:06")));
    vi.stubEnv("SOURCE_ROOT", root);
    vi.stubEnv("OLIVIA_PERSON_SELECT_ROOTS", JSON.stringify([root]));

    const payload: BridgeRawCopyPayload = {
      sourceKind,
      jpgRoot: { kind: "raw", folderName: "JPG전체", projectKey: "fixture", relativePath: `${sourceKind === "nas" ? "root-0/" : ""}1116_촬영/JPG전체` },
      selectedJpgs: files.map((name) => ({ name: `${name}.JPG`, relativePath: `${name}.JPG`, size: rawData.length, captureTimeMs: timestamp })),
    };
    try {
      const result = await executeBridgeRawCopy(payload);
      expect(result).toMatchObject({ selected: 17, copied: 17, alreadyCopied: 0, missing: 0, duplicates: 0, failed: 0, outputDir: output });
      expect(await readFile(path.join(output, "R5K05250.cr3"))).toEqual(await readFile(direct));
      expect(await readFile(path.join(output, "R5K05250.xmp"))).toEqual(await readFile(sidecar));
      const [source, copied] = await Promise.all([fileAttributes.readFileAttributeSnapshot(direct), fileAttributes.readFileAttributeSnapshot(path.join(output, "R5K05250.cr3"))]);
      expect(copied).toEqual(source);
      expect(await readFile(path.join(jpgRoot, "R5K05250.JPG"))).toEqual(rawData);
      expect(await executeBridgeRawCopy(payload)).toMatchObject({ copied: 0, alreadyCopied: 17, failed: 0 });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("uses the parent before searching the shoot folder above it", async () => {
    const root = await temporaryRoot();
    const shoot = path.join(root, "촬영");
    const jpgDir = path.join(shoot, "카드", "JPG");
    const data = Buffer.from(makeTiff());
    await mkdir(jpgDir, { recursive: true });
    await mkdir(path.join(shoot, "원본"), { recursive: true });
    await Promise.all([
      writeFile(path.join(jpgDir, "DSC00909.JPG"), data),
      writeFile(path.join(jpgDir, "DSC01219.JPG"), data),
      writeFile(path.join(shoot, "카드", "DSC00909.ARW"), data),
      writeFile(path.join(shoot, "원본", "DSC00909.CR3"), data),
      writeFile(path.join(shoot, "원본", "DSC01219.CR3"), data),
    ]);
    vi.stubEnv("SOURCE_ROOT", root);
    try {
      const result = await executeBridgeRawCopy({
        sourceKind: "nas",
        jpgRoot: { kind: "raw", folderName: "JPG", projectKey: "test", relativePath: "촬영/카드/JPG" },
        selectedJpgs: ["DSC00909.JPG", "DSC01219.JPG"].map((name) => ({ name, relativePath: name, size: data.length, captureTimeMs: null })),
      });
      expect(result).toMatchObject({ copied: 2, duplicates: 0 });
      expect((await readdir(path.join(shoot, "Selected_RAW"))).sort()).toEqual(["DSC00909.ARW", "DSC01219.CR3"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("previews an editable result path without creating it and checks it again before copying", async () => {
    const root = await realpath(await temporaryRoot());
    const shoot = path.join(root, "1116_미리확인");
    const jpgRoot = path.join(shoot, "JPG전체");
    const rawRoot = path.join(shoot, "카드");
    const outputFolder = "납품/확정_RAW";
    const outputDir = path.join(shoot, outputFolder);
    const data = Buffer.from(makeTiff());
    const selected = ["A", "B", "C"];
    await Promise.all([mkdir(jpgRoot, { recursive: true }), mkdir(rawRoot, { recursive: true })]);
    await Promise.all(selected.map((name) => writeFile(path.join(jpgRoot, name + ".JPG"), data)));
    const sourceRaw = path.join(shoot, "A.cr3");
    await Promise.all([
      writeFile(sourceRaw, data),
      writeFile(path.join(shoot, "A.xmp"), "Adobe XMP fixture"),
      writeFile(path.join(rawRoot, "C.ARW"), data),
      writeFile(path.join(rawRoot, "C.NEF"), data),
    ]);
    vi.stubEnv("SOURCE_ROOT", root);
    const payload: BridgeRawCopyPayload = {
      sourceKind: "local", jpgRoot: { kind: "raw", folderName: "JPG전체", projectKey: "checked", relativePath: "1116_미리확인/JPG전체" },
      selectedJpgs: selected.map((name) => ({ name: name + ".JPG", relativePath: name + ".JPG", size: data.length, captureTimeMs: null })),
    };
    try {
      const preview = await executeBridgeRawCopy(payload, {}, { mode: "preview", outputFolder });
      expect(preview).toMatchObject({ selected: 3, copied: 0, missing: 1, duplicates: 1, failed: 0, alreadyCopied: 0, outputDir, preview: { found: 1 } });
      expect(await readdir(shoot)).not.toContain("납품");
      await utimes(sourceRaw, 1_750_000_000, 1_750_000_000);
      await expect(executeBridgeRawCopy(payload, {}, { mode: "copy", outputFolder, previewKey: preview.preview!.key })).rejects.toThrow("미리 확인한 뒤");
      await expect(executeBridgeRawCopy(payload, {}, { mode: "move", outputFolder, previewKey: preview.preview!.key })).rejects.toThrow("미리 확인한 뒤");
      expect(await readdir(shoot)).not.toContain("납품");

      const recheck = await executeBridgeRawCopy(payload, {}, { mode: "preview", outputFolder });
      const copied = await executeBridgeRawCopy(payload, {}, { mode: "copy", outputFolder, previewKey: recheck.preview!.key });
      expect(copied).toMatchObject({ copied: 1, missing: 1, duplicates: 1, failed: 0, outputDir });
      expect(await readdir(outputDir)).toEqual(["A.cr3", "A.xmp"]);
      expect(await readFile(sourceRaw)).toEqual(data);
      expect(await fileAttributes.readFileAttributeSnapshot(path.join(outputDir, "A.cr3"))).toEqual(await fileAttributes.readFileAttributeSnapshot(sourceRaw));

      const existing = await executeBridgeRawCopy(payload, {}, { mode: "preview", outputFolder });
      expect(existing).toMatchObject({ alreadyCopied: 1, failed: 0, copied: 0, preview: { found: 0 } });
      const conflict = path.join(outputDir, "A.cr3");
      await writeFile(conflict, "collision fixture");
      const conflicting = await executeBridgeRawCopy(payload, {}, { mode: "preview", outputFolder });
      expect(conflicting).toMatchObject({ alreadyCopied: 0, failed: 1, copied: 0, preview: { found: 0 } });
      expect(await readFile(conflict, "utf8")).toBe("collision fixture");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(["local", "nas"] as const)("검증한 새 RAW만 이동하고 결과의 내용과 속성을 보존한다 (%s)", async (sourceKind) => {
    const root = await realpath(await temporaryRoot());
    const shoot = path.join(root, "1116_이동확인");
    const jpgRoot = path.join(shoot, "JPG전체");
    const outputFolder = "Selected_RAW";
    const outputDir = path.join(shoot, outputFolder);
    const raw = path.join(shoot, "A.CR3");
    const existing = path.join(shoot, "B.CR3");
    const sidecar = path.join(shoot, "A.xmp");
    const data = Buffer.from(makeTiff());
    const selectedJpgs = ["A.JPG", "같은 사진/A.JPG", "B.JPG"].map((relativePath) => ({
      name: path.basename(relativePath), relativePath, size: data.length, captureTimeMs: null,
    }));
    await Promise.all([mkdir(path.join(jpgRoot, "같은 사진"), { recursive: true }), mkdir(outputDir, { recursive: true })]);
    await Promise.all([
      ...selectedJpgs.map(({ relativePath }) => writeFile(path.join(jpgRoot, relativePath), data)),
      writeFile(raw, data), writeFile(existing, data), writeFile(sidecar, "Adobe XMP fixture"),
    ]);
    await utimes(raw, 1_750_000_000, 1_750_000_000);
    await execFileAsync("/usr/bin/xattr", ["-w", "com.olivia.rawMoveFixture", "attribute", raw]);
    await execFileAsync("/usr/bin/ditto", [existing, path.join(outputDir, "B.CR3")]);
    const attributes = await fileAttributes.readFileAttributeSnapshot(raw);
    vi.stubEnv("SOURCE_ROOT", root);
    vi.stubEnv("OLIVIA_PERSON_SELECT_ROOTS", JSON.stringify([root]));
    const payload: BridgeRawCopyPayload = {
      sourceKind,
      jpgRoot: { kind: "raw", folderName: "JPG전체", projectKey: "move", relativePath: (sourceKind === "nas" ? "root-0/" : "") + "1116_이동확인/JPG전체" },
      selectedJpgs,
    };
    try {
      const preview = await executeBridgeRawCopy(payload, {}, { mode: "preview", outputFolder });
      expect(preview).toMatchObject({ preview: { movable: 1 }, alreadyCopied: 1 });
      expect(await readFile(raw)).toEqual(data);
      const result = await executeBridgeRawCopy(payload, {}, { mode: "move", outputFolder, previewKey: preview.preview!.key });
      expect(result).toMatchObject({ moved: 1, copied: 0, alreadyCopied: 1, failed: 0, outputDir });
      await expect(readFile(raw)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFile(existing)).toEqual(data);
      expect(await readFile(path.join(jpgRoot, "A.JPG"))).toEqual(data);
      expect(await readFile(path.join(outputDir, "A.CR3"))).toEqual(data);
      expect(await fileAttributes.readFileAttributeSnapshot(path.join(outputDir, "A.CR3"))).toEqual(attributes);
      expect(await readFile(path.join(outputDir, "A.xmp"), "utf8")).toEqual(await readFile(sidecar, "utf8"));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(["sidecar-conflict", "changed-result", "cancel"] as const)("이동 준비에 문제가 생기면 RAW 원본을 보존한다 (%s)", async (scenario) => {
    const root = await realpath(await temporaryRoot());
    const shoot = path.join(root, "1116_이동실패");
    const jpgRoot = path.join(shoot, "JPG전체");
    const outputFolder = "Selected_RAW";
    const outputDir = path.join(shoot, outputFolder);
    const raw = path.join(shoot, "A.CR3");
    const resultRaw = path.join(outputDir, "A.CR3");
    const data = Buffer.from(makeTiff());
    await Promise.all([mkdir(jpgRoot, { recursive: true }), mkdir(outputDir, { recursive: true })]);
    await Promise.all([
      writeFile(raw, data), writeFile(path.join(jpgRoot, "A.JPG"), data), writeFile(path.join(shoot, "A.xmp"), "XMP"),
    ]);
    vi.stubEnv("SOURCE_ROOT", root);
    const payload: BridgeRawCopyPayload = {
      sourceKind: "local",
      jpgRoot: { kind: "raw", folderName: "JPG전체", projectKey: "move-failure", relativePath: "1116_이동실패/JPG전체" },
      selectedJpgs: [{ name: "A.JPG", relativePath: "A.JPG", size: data.length, captureTimeMs: null }],
    };
    try {
      const preview = await executeBridgeRawCopy(payload, {}, { mode: "preview", outputFolder });
      expect(preview.preview?.movable).toBe(1);
      let transferring = false;
      const result = await executeBridgeRawCopy(payload, {
        async onProgress({ message }) {
          if (!message.includes("RAW를 이동하는 중")) return;
          transferring = true;
          if (scenario === "sidecar-conflict") await writeFile(path.join(outputDir, "A.xmp"), "기존 XMP");
        },
        async shouldCancel() {
          if (!transferring) return false;
          if (scenario === "changed-result") await writeFile(resultRaw, "다른 결과 파일");
          return scenario === "cancel";
        },
      }, { mode: "move", outputFolder, previewKey: preview.preview!.key });
      expect(result).toMatchObject({ moved: 0, failed: scenario === "cancel" ? 0 : 1 });
      expect(await readFile(raw)).toEqual(data);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(["완료", "후속 XMP 충돌", "복사 후 결과 변경", "삭제 전 취소"] as const)("전체 복사·검증 뒤에만 RAW 원본을 삭제한다 (%s)", async (scenario) => {
    const root = await realpath(await temporaryRoot());
    const source = path.join(root, "1212_일괄이동");
    const outputFolder = "Selected_RAW";
    const output = path.join(source, outputFolder);
    const first = path.join(source, "A.CR3");
    const second = path.join(source, "B.CR3");
    await mkdir(output, { recursive: true });
    await Promise.all([
      writeFile(first, "RAW A"),
      writeFile(second, "RAW B"),
      writeFile(path.join(source, "B.xmp"), "XMP B"),
      writeFile(path.join(source, "다른사진.CR3"), "다른 RAW"),
    ]);
    vi.stubEnv("SOURCE_ROOT", root);
    const payload: BridgeRawSearchPayload = {
      sourceKind: "local", rawSearch: { path: source, includeSubfolders: true },
      files: [{ name: "A" }, { name: "B" }],
    };
    try {
      const preview = await executeBridgeRawCopy(payload, {}, { mode: "preview", outputFolder });
      expect(preview.preview?.movable).toBe(2);
      let beforeDeletion = false;
      let originalsAtSecondCopy: string[] | undefined;
      let copiesAtDeletionGate: string[] | undefined;
      const result = await executeBridgeRawCopy(payload, {
        async onProgress({ message }) {
          if (message.startsWith("B RAW를 이동하는 중")) {
            originalsAtSecondCopy = await Promise.all([readFile(first, "utf8"), readFile(second, "utf8")]);
            if (scenario === "후속 XMP 충돌") await writeFile(path.join(output, "B.xmp"), "기존 XMP 유지");
          }
          if (message.startsWith("RAW 전체 복사·검증 완료")) {
            beforeDeletion = true;
            copiesAtDeletionGate = await Promise.all(["A.CR3", "B.CR3", "B.xmp"].map((name) => readFile(path.join(output, name), "utf8")));
            if (scenario === "복사 후 결과 변경") await writeFile(path.join(output, "A.CR3"), "변경한 RAW");
          }
        },
        async shouldCancel() { return scenario === "삭제 전 취소" && beforeDeletion; },
      }, { mode: "move", outputFolder, previewKey: preview.preview!.key });
      expect(originalsAtSecondCopy).toEqual(["RAW A", "RAW B"]);
      if (scenario !== "후속 XMP 충돌") expect(copiesAtDeletionGate).toEqual(["RAW A", "RAW B", "XMP B"]);
      expect(await readFile(path.join(source, "B.xmp"), "utf8")).toBe("XMP B");
      expect(await readFile(path.join(source, "다른사진.CR3"), "utf8")).toBe("다른 RAW");
      if (scenario === "완료") {
        expect(result).toMatchObject({ moved: 2, failed: 0 });
        await expect(readFile(first)).rejects.toMatchObject({ code: "ENOENT" });
        await expect(readFile(second)).rejects.toMatchObject({ code: "ENOENT" });
      } else {
        expect(result).toMatchObject({ moved: 0, failed: scenario === "삭제 전 취소" ? 0 : 1 });
        expect(await readFile(first, "utf8")).toBe("RAW A");
        expect(await readFile(second, "utf8")).toBe("RAW B");
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("중복과 시간 불일치, 미발견을 구분하고 기존 파일과 원본을 보호한다", async () => {
    const root = await realpath(await temporaryRoot());
    const shoot = path.join(root, "1116_촬영");
    const jpgRoot = path.join(shoot, "JPG전체");
    const output = path.join(shoot, "Selected_RAW");
    const data = Buffer.from(makeTiff());
    await Promise.all(["JPG전체/카메라", "RAW", "다른 카드", "Selected_RAW"].map((folder) => mkdir(path.join(shoot, folder), { recursive: true })));
    const names = ["dup", "mismatch", "missing", "conflict", "same", "정규화"];
    await Promise.all(names.map((name) => writeFile(path.join(jpgRoot, "카메라", `${name}.jpg`), data)));
    for (const file of ["RAW/dup.CR2", "다른 카드/dup.NEF", "RAW/conflict.RAF", "RAW/same.DNG", `RAW/${"정규화".normalize("NFD")}.Cr3`]) {
      await writeFile(path.join(shoot, file), data);
    }
    await writeFile(path.join(shoot, "RAW/mismatch.CR3"), Buffer.from(makeTiff("2026:11:16 12:20:06")));
    await writeFile(path.join(output, "conflict.RAF"), "different existing file");
    await writeFile(path.join(output, "missing.CR3"), data);
    await execFileAsync("/usr/bin/ditto", [path.join(shoot, "RAW/same.DNG"), path.join(output, "same.DNG")]);
    vi.stubEnv("SOURCE_ROOT", root);
    try {
      const result = await executeBridgeRawCopy({
        sourceKind: "nas",
        jpgRoot: { kind: "raw", folderName: "JPG전체", projectKey: "fixture", relativePath: "1116_촬영/JPG전체" },
        selectedJpgs: names.map((name) => ({ name: `${name}.jpg`, relativePath: `카메라/${name}.jpg`, size: data.length, captureTimeMs: null })),
      });
      expect(result).toMatchObject({ selected: 6, copied: 1, alreadyCopied: 1, missing: 2, duplicates: 1, failed: 1, outputDir: output });
      expect(result.issues.map(({ kind, fileName }) => [kind, fileName])).toEqual([
        ["duplicate", "dup.jpg"], ["missing", "mismatch.jpg"], ["missing", "missing.jpg"], ["error", "conflict.jpg"],
      ]);
      expect(await readFile(path.join(output, "conflict.RAF"), "utf8")).toBe("different existing file");
      expect((await readdir(output)).map((name) => name.normalize("NFC")).sort()).toEqual(["conflict.RAF", "missing.CR3", "same.DNG", "정규화.Cr3"].sort());
    } finally {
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
