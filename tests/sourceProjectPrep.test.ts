import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  assertSafeSourceJpgRelocation,
  preparePrimaryPhotoProject,
} from "@/lib/photo-classifier/node/sourceProjectPrep";
import type { RunnerRoots } from "@/lib/photo-classifier/node/types";

const temporaryDirectories: string[] = [];

async function testRoots(): Promise<{ base: string; roots: RunnerRoots }> {
  const base = await mkdtemp(path.join(os.tmpdir(), "olivia-source-prep-"));
  temporaryDirectories.push(base);
  const roots = { sourceRoot: path.join(base, "ssd1"), workRoot: path.join(base, "ssd2") };
  await Promise.all([mkdir(roots.sourceRoot), mkdir(roots.workRoot)]);
  return { base, roots };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("SSD1 primary JPG preparation", () => {
  it("uses the selected Bridge NAS root without picking a same-named folder on another root", async () => {
    const { roots } = await testRoots();
    vi.stubEnv("OLIVIA_PERSON_SELECT_ROOTS", JSON.stringify([roots.sourceRoot, roots.workRoot]));
    const other = path.join(roots.sourceRoot, "촬영");
    const selected = path.join(roots.workRoot, "촬영");
    await Promise.all([mkdir(other), mkdir(selected)]);
    await writeFile(path.join(other, "DSC00909.JPG"), "other shoot");
    await writeFile(path.join(selected, "DSC00909.JPG"), "selected shoot");
    await writeFile(path.join(selected, "DSC00909.ARW"), "original RAW");

    await expect(preparePrimaryPhotoProject("root-1/촬영")).resolves.toMatchObject({
      projectPath: "root-1/촬영", jpgMoved: 1, rawUntouched: 1, status: "JPG_MERGE_COMPLETED",
    });
    await expect(readFile(path.join(selected, "JPG전체", "DSC00909.JPG"), "utf8")).resolves.toBe("selected shoot");
    await expect(readFile(path.join(selected, "DSC00909.ARW"), "utf8")).resolves.toBe("original RAW");
    await expect(readFile(path.join(other, "DSC00909.JPG"), "utf8")).resolves.toBe("other shoot");
  });

  it("moves JPG files (including nested folders) into JPG전체 and leaves RAW in place", async () => {
    const { roots } = await testRoots();
    const project = path.join(roots.sourceRoot, "0914_OO클리닉");
    await mkdir(project);
    await writeFile(path.join(project, "A001.ARW"), "raw-1");
    await writeFile(path.join(project, "A002.CR3"), "raw-2");
    await writeFile(path.join(project, "A001.JPG"), "jpg-1");
    await writeFile(path.join(project, "A002.jpeg"), "jpg-2");
    await writeFile(path.join(project, "notes.txt"), "keep");

    const progress: Array<{ current?: number; total?: number; message: string }> = [];
    const result = await preparePrimaryPhotoProject("0914_OO클리닉", {
      roots,
      onProgress: (entry) => progress.push(entry),
    });
    expect(result).toMatchObject({ projectPath: "0914_OO클리닉", jpgMoved: 2, jpgAlreadyPrepared: 0, rawUntouched: 2, status: "JPG_MERGE_COMPLETED" });
    expect(progress.map(({ current, total }) => ({ current, total }))).toEqual([
      { current: 0, total: 2 },
      { current: 1, total: 2 },
      { current: 2, total: 2 },
    ]);
    await expect(readFile(path.join(project, "A001.ARW"), "utf8")).resolves.toBe("raw-1");
    await expect(readFile(path.join(project, "A002.CR3"), "utf8")).resolves.toBe("raw-2");
    await expect(readFile(path.join(project, "JPG전체", "A001.JPG"), "utf8")).resolves.toBe("jpg-1");
    await expect(readFile(path.join(project, "JPG전체", "A002.jpeg"), "utf8")).resolves.toBe("jpg-2");
    await expect(readFile(path.join(project, "notes.txt"), "utf8")).resolves.toBe("keep");
  });

  it("keeps nested JPG groups inside JPG전체 while preserving nested RAW", async () => {
    const { roots } = await testRoots();
    const project = path.join(roots.sourceRoot, "nested");
    await mkdir(path.join(project, "A"), { recursive: true });
    await mkdir(path.join(project, "B"), { recursive: true });
    await writeFile(path.join(project, "A", "DSC001.ARW"), "raw-a");
    await writeFile(path.join(project, "A", "DSC001.JPG"), "jpg-a");
    await writeFile(path.join(project, "B", "DSC002.JPG"), "jpg-b");
    const result = await preparePrimaryPhotoProject("nested", { roots });
    expect(result).toMatchObject({ jpgMoved: 2, status: "JPG_MERGE_COMPLETED" });
    await expect(readFile(path.join(project, "JPG전체", "A", "DSC001.JPG"), "utf8")).resolves.toBe("jpg-a");
    await expect(readFile(path.join(project, "JPG전체", "B", "DSC002.JPG"), "utf8")).resolves.toBe("jpg-b");
    await expect(readFile(path.join(project, "A", "DSC001.ARW"), "utf8")).resolves.toBe("raw-a");
  });

  it("keeps same basenames from different subfolders separate", async () => {
    const { roots } = await testRoots();
    const project = path.join(roots.sourceRoot, "duplicates");
    await mkdir(path.join(project, "A"), { recursive: true });
    await mkdir(path.join(project, "B"), { recursive: true });
    await writeFile(path.join(project, "A", "same.JPG"), "one");
    await writeFile(path.join(project, "B", "same.JPG"), "two");
    const result = await preparePrimaryPhotoProject("duplicates", { roots });
    expect(result).toMatchObject({ status: "JPG_MERGE_COMPLETED", jpgMoved: 2 });
    await expect(readFile(path.join(project, "JPG전체", "A", "same.JPG"), "utf8")).resolves.toBe("one");
    await expect(readFile(path.join(project, "JPG전체", "B", "same.JPG"), "utf8")).resolves.toBe("two");
  });

  it("평평하게 모을 때 카메라 폴더를 만들지 않고 중복 파일명에 폴더명을 붙인다", async () => {
    const { roots } = await testRoots();
    const project = path.join(roots.sourceRoot, "camera-flat");
    await mkdir(path.join(project, "100MSDCF"), { recursive: true });
    await mkdir(path.join(project, "101MSDCF"), { recursive: true });
    await writeFile(path.join(project, "100MSDCF", "IMG_0001.JPG"), "one");
    await writeFile(path.join(project, "101MSDCF", "IMG_0001.JPG"), "two");

    const result = await preparePrimaryPhotoProject("camera-flat", { roots, flattenJpgs: true });

    expect(result).toMatchObject({ status: "JPG_MERGE_COMPLETED", jpgMoved: 2 });
    expect(await readdir(path.join(project, "JPG전체"))).toEqual([
      "100MSDCF_IMG_0001.JPG",
      "101MSDCF_IMG_0001.JPG",
    ]);
    await expect(readFile(path.join(project, "JPG전체", "100MSDCF_IMG_0001.JPG"), "utf8")).resolves.toBe("one");
    await expect(readFile(path.join(project, "JPG전체", "101MSDCF_IMG_0001.JPG"), "utf8")).resolves.toBe("two");
  });

  it("상위 두 폴더 이름으로 묶고 재실행에서 같은 묶음을 쓴다", async () => {
    const { roots } = await testRoots();
    const project = path.join(roots.sourceRoot, "김대식");
    const camera = path.join(project, "100MSDCF");
    await mkdir(camera, { recursive: true });
    await writeFile(path.join(camera, "IMG_0001.JPG"), "jpeg");
    await writeFile(path.join(camera, "IMG_0001.ARW"), "raw");

    await expect(preparePrimaryPhotoProject("김대식", { roots, groupBySourceFolder: true }))
      .resolves.toMatchObject({ status: "JPG_MERGE_COMPLETED", jpgMoved: 1, rawUntouched: 1 });
    const grouped = path.join(project, "JPG전체", "김대식_100MSDCF_JPG");
    await expect(readFile(path.join(grouped, "IMG_0001.JPG"), "utf8")).resolves.toBe("jpeg");
    await expect(readFile(path.join(camera, "IMG_0001.ARW"), "utf8")).resolves.toBe("raw");

    await writeFile(path.join(camera, "IMG_0002.JPG"), "new jpeg");
    await expect(preparePrimaryPhotoProject("김대식", { roots, groupBySourceFolder: true }))
      .resolves.toMatchObject({ status: "JPG_MERGE_COMPLETED", jpgMoved: 1, jpgAlreadyPrepared: 1 });
    await expect(readFile(path.join(grouped, "IMG_0002.JPG"), "utf8")).resolves.toBe("new jpeg");
  });

  it("두 원본이 같은 그룹의 같은 파일명으로 모이면 이동 전에 보고한다", async () => {
    const { roots } = await testRoots();
    const project = path.join(roots.sourceRoot, "촬영");
    const first = path.join(project, "A_B", "C", "same.JPG");
    const second = path.join(project, "A", "B_C", "same.JPG");
    await mkdir(path.dirname(first), { recursive: true });
    await mkdir(path.dirname(second), { recursive: true });
    await writeFile(first, "one");
    await writeFile(second, "two");

    const result = await preparePrimaryPhotoProject("촬영", { roots, groupBySourceFolder: true });
    expect(result).toMatchObject({ status: "REVIEW_REQUIRED", jpgMoved: 0, conflicts: [{ reason: "duplicate_filename" }] });
    await expect(readFile(first, "utf8")).resolves.toBe("one");
    await expect(readFile(second, "utf8")).resolves.toBe("two");
    await expect(stat(path.join(project, "JPG전체"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("preserves RAW filename, size, and mtime", async () => {
    const { roots } = await testRoots();
    const project = path.join(roots.sourceRoot, "shoot");
    await mkdir(project);
    const raw = path.join(project, "A001.ARW");
    await writeFile(raw, "raw-content");
    const fixedTime = new Date("2026-09-14T00:00:00.000Z");
    await utimes(raw, fixedTime, fixedTime);
    await writeFile(path.join(project, "A001.JPG"), "jpg-content");
    const before = await stat(raw);

    await preparePrimaryPhotoProject("shoot", { roots });
    const after = await stat(raw);
    expect({ size: after.size, mtimeMs: after.mtimeMs }).toEqual({ size: before.size, mtimeMs: before.mtimeMs });
  });

  it("moves JPG by rename without changing its filesystem metadata", async () => {
    const { roots } = await testRoots();
    const project = path.join(roots.sourceRoot, "jpg-metadata");
    await mkdir(project);
    const jpg = path.join(project, "A001.JPG");
    await writeFile(jpg, "jpeg-payload");
    const fixedTime = new Date("2026-09-14T00:00:00.000Z");
    await utimes(jpg, fixedTime, fixedTime);
    const before = await stat(jpg);
    await preparePrimaryPhotoProject("jpg-metadata", { roots });
    const after = await stat(path.join(project, "JPG전체", "A001.JPG"));
    expect({ size: after.size, mtimeMs: after.mtimeMs }).toEqual({ size: before.size, mtimeMs: before.mtimeMs });
  });

  it("is idempotent and moves only newly arrived JPG files", async () => {
    const { roots } = await testRoots();
    const project = path.join(roots.sourceRoot, "shoot");
    await mkdir(project);
    await writeFile(path.join(project, "A001.ARW"), "raw");
    await writeFile(path.join(project, "A001.JPG"), "one");

    await expect(preparePrimaryPhotoProject("shoot", { roots })).resolves.toMatchObject({ jpgMoved: 1 });
    await writeFile(path.join(project, "A002.JPG"), "two");
    const second = await preparePrimaryPhotoProject("shoot", { roots });
    expect(second).toMatchObject({ jpgMoved: 1, jpgAlreadyPrepared: 1, rawUntouched: 1, status: "JPG_MERGE_COMPLETED" });
    expect(await readdir(path.join(project, "JPG전체"))).toEqual(expect.arrayContaining(["A001.JPG", "A002.JPG"]));
  });

  it("이미 있는 동일 JPG 때문에 실패하지 않고 남은 JPG만 이어서 정리한다", async () => {
    const { roots } = await testRoots();
    const project = path.join(roots.sourceRoot, "resume");
    await mkdir(path.join(project, "JPG전체"), { recursive: true });
    await writeFile(path.join(project, "JPG전체", "A001.JPG"), "one");
    await writeFile(path.join(project, "A001.JPG"), "one");
    await writeFile(path.join(project, "A002.JPG"), "two");
    const result = await preparePrimaryPhotoProject("resume", { roots });
    expect(result).toMatchObject({ status: "JPG_MERGE_COMPLETED", jpgMoved: 1 });
    await expect(readFile(path.join(project, "JPG전체", "A002.JPG"), "utf8")).resolves.toBe("two");
  });

  it("recognizes an existing decomposed-Unicode JPG전체 directory", async () => {
    const { roots } = await testRoots();
    const project = path.join(roots.sourceRoot, "unicode-directory");
    const decomposedDirectoryName = "JPG전체".normalize("NFD");
    await mkdir(path.join(project, decomposedDirectoryName), { recursive: true });
    await writeFile(path.join(project, decomposedDirectoryName, "A001.JPG"), "prepared");
    await writeFile(path.join(project, "A002.JPG"), "new");

    const result = await preparePrimaryPhotoProject("unicode-directory", { roots });

    expect(result).toMatchObject({
      jpgMoved: 1,
      jpgAlreadyPrepared: 1,
      status: "JPG_MERGE_COMPLETED",
    });
    expect((await readdir(project)).filter((name) => name.normalize("NFC") === "JPG전체")).toHaveLength(1);
    await expect(readFile(path.join(project, decomposedDirectoryName, "A001.JPG"), "utf8")).resolves.toBe("prepared");
    await expect(readFile(path.join(project, decomposedDirectoryName, "A002.JPG"), "utf8")).resolves.toBe("new");
  });

  it("does not overwrite an existing destination and requests review", async () => {
    const { roots } = await testRoots();
    const project = path.join(roots.sourceRoot, "shoot");
    await mkdir(path.join(project, "JPG전체"), { recursive: true });
    await writeFile(path.join(project, "A001.JPG"), "source-version");
    await writeFile(path.join(project, "JPG전체", "A001.JPG"), "prepared-version");

    const result = await preparePrimaryPhotoProject("shoot", { roots });
    expect(result).toMatchObject({ jpgMoved: 0, status: "REVIEW_REQUIRED" });
    expect(result.conflicts).toHaveLength(1);
    await expect(readFile(path.join(project, "A001.JPG"), "utf8")).resolves.toBe("source-version");
    await expect(readFile(path.join(project, "JPG전체", "A001.JPG"), "utf8")).resolves.toBe("prepared-version");
  });

  it("rejects traversal, absolute paths, the source root, and a symlink project", async () => {
    const { base, roots } = await testRoots();
    await expect(preparePrimaryPhotoProject("", { roots })).rejects.toThrow(/project 경로/);
    await expect(preparePrimaryPhotoProject("../outside", { roots })).rejects.toThrow(/상대경로|올바르지 않습니다/);
    await expect(preparePrimaryPhotoProject(path.join(roots.sourceRoot, "shoot"), { roots })).rejects.toThrow(/상대경로/);
    const outside = path.join(base, "outside");
    await mkdir(outside);
    await symlink(outside, path.join(roots.sourceRoot, "linked-project"));
    await expect(preparePrimaryPhotoProject("linked-project", { roots })).rejects.toThrow(/심볼릭 링크/);
  });

  it("rejects RAW and non-JPG relocation targets", async () => {
    const { roots } = await testRoots();
    const project = path.join(roots.sourceRoot, "shoot");
    await mkdir(path.join(project, "JPG전체"), { recursive: true });
    await writeFile(path.join(project, "A001.ARW"), "raw");
    await expect(assertSafeSourceJpgRelocation({
      sourceRoot: roots.sourceRoot,
      projectRoot: project,
      source: path.join(project, "A001.ARW"),
      destination: path.join(project, "JPG전체", "A001.ARW"),
    })).rejects.toThrow(/JPG\/JPEG/);
    await writeFile(path.join(project, "A001.JPG"), "jpg");
    await expect(assertSafeSourceJpgRelocation({
      sourceRoot: roots.sourceRoot,
      projectRoot: project,
      source: path.join(project, "A001.JPG"),
      destination: path.join(project, "Scene01", "A001.JPG"),
    })).rejects.toThrow(/JPG전체/);
  });
});
