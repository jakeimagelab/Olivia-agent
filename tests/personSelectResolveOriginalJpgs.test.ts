import type { Dirent } from "node:fs";
import { link, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveOriginalJpgs } from "@/lib/person-select/node/resolveOriginalJpgs";

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, readdir: vi.fn(fs.readdir) };
});

describe("resolveOriginalJpgs", () => {
  let sandbox: string;
  let root: string;
  beforeEach(async () => {
    sandbox = await mkdtemp(path.join(tmpdir(), "olivia-original-jpgs-"));
    root = path.join(sandbox, "JPG");
    await mkdir(root);
  });
  afterEach(async () => {
    vi.mocked(readdir).mockClear();
    await rm(sandbox, { recursive: true, force: true });
  });
  async function photo(relativePath: string, size = 3) {
    const file = path.join(root, relativePath);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, Buffer.alloc(size));
  }

  it("preserves disk spelling, order and exact paths even with same-size duplicates elsewhere", async () => {
    const folder = "개인사진".normalize("NFD");
    const file = "촬영.JPEG".normalize("NFD");
    await photo(`${folder}/${file}`);
    await photo(`other/${file}`);
    await photo("a.jpg");
    const actualFolder = (await readdir(root)).find((entry) => entry.normalize("NFC") === "개인사진")!;
    const [actualFile] = await readdir(path.join(root, actualFolder));
    await expect(resolveOriginalJpgs(root, [
      { relativePath: "a.jpg", size: null },
      { relativePath: "missing.JPG", size: 3 },
      { relativePath: "개인사진/촬영.JPEG", size: 3 },
    ])).resolves.toEqual(["a.jpg", null, `${actualFolder}/${actualFile}`]);
  });

  it("recovers a moved JPG only by a unique filename and known matching size across the tree", async () => {
    const deep = `${"nested/".repeat(18)}a.JPG`;
    await photo(deep);
    await photo("other/a.JPG", 4);
    await photo("moved/b.JPG");
    await photo("moved/c.JPG");
    await photo("moved/d.JPG");
    await photo("other/d.JPG");
    await expect(resolveOriginalJpgs(root, [
      { relativePath: "old/a.JPG", size: 3 },
      { relativePath: "old/b.JPG" },
      { relativePath: "old/c.JPG", size: 6 },
      { relativePath: "old/d.JPG", size: 3 },
    ])).resolves.toEqual([deep, null, null, null]);
  });

  it("never substitutes a different file when the exact path has changed size", async () => {
    await photo("a.JPG", 8);
    await photo("other/a.JPG");
    await expect(resolveOriginalJpgs(root, [{ relativePath: "a.JPG", size: 3 }])).resolves.toEqual([null]);
  });

  it("rejects equivalent NFC entries, including a collision in a parent directory", async () => {
    await photo("한글.JPG");
    await photo("사진/b.JPG");
    const entries = await readdir(root, { withFileTypes: true });
    // APFS normally collapses these spellings. Model a NAS listing that exposes both.
    const duplicateNames = entries.map((entry) => ({
      name: entry.name.normalize(entry.name === entry.name.normalize("NFC") ? "NFD" : "NFC"),
      isDirectory: () => false, isFile: () => false, isSymbolicLink: () => false,
    } as Dirent));
    const listing: (dir: string, options: { withFileTypes: true }) => Promise<Dirent[]> = readdir;
    vi.mocked(listing).mockResolvedValueOnce([...entries, ...duplicateNames]);
    await expect(resolveOriginalJpgs(root, [
      { relativePath: "한글.JPG", size: 3 },
      { relativePath: "사진/b.JPG", size: 3 },
      { relativePath: "other/b.JPG", size: 3 },
    ])).resolves.toEqual([null, null, null]);
  });

  it("resolves all 560 paths in manifest order after 294 files moved within the JPG tree", async () => {
    const files = Array.from({ length: 560 }, (_, i) => ({ relativePath: `person-${i % 4}/${i}.JPG`, size: 7 }));
    const expected = files.map(({ relativePath }, i) => i < 294 ? `reorganized/${relativePath}` : relativePath);
    for (let offset = 0; offset < expected.length; offset += 24) {
      await Promise.all(expected.slice(offset, offset + 24).map((name) => photo(name, 7)));
    }
    await expect(resolveOriginalJpgs(root, files)).resolves.toEqual(expected);
  });

  it("rejects duplicate requests, conflicting fallbacks and duplicate physical files, reserving exact matches first", async () => {
    await photo("a.JPG");
    await photo("b.JPG");
    await photo("한글/c.JPG");
    await link(path.join(root, "a.JPG"), path.join(root, "alias.JPG"));
    await expect(resolveOriginalJpgs(root, [
      { relativePath: "old/a.JPG", size: 3 },
      { relativePath: "a.JPG" },
      { relativePath: "alias.JPG" },
      { relativePath: "person1/b.JPG", size: 3 },
      { relativePath: "person2/b.JPG", size: 3 },
      { relativePath: "한글/c.JPG" },
      { relativePath: "한글/c.JPG".normalize("NFD"), size: 3 },
    ])).resolves.toEqual([null, "a.JPG", null, null, null, null, null]);
  });

  it("does not follow symlinks, hidden/system folders or unsafe request paths, including fallback attempts", async () => {
    await photo("valid/a.JPG");
    await photo("valid/b.PNG");
    await photo(".hidden/c.JPG");
    await photo("@eaDir/d.JPG");
    await photo("#recycle/e.JPG");
    await photo("__MACOSX/f.JPG");
    await writeFile(path.join(sandbox, "outside.JPG"), "123");
    await symlink(sandbox, path.join(root, "external"));
    await symlink(path.join(sandbox, "outside.JPG"), path.join(root, "shortcut.JPG"));
    const invalid = [
      "valid/b.PNG", "old/c.JPG", "old/d.JPG", "old/e.JPG", "old/f.JPG", "external/outside.JPG",
      "shortcut.JPG", "old/outside.JPG", "external/a.JPG", "../a.JPG", "valid/../a.JPG", "/a.JPG",
      "C:/a.JPG", "valid\\a.JPG", ".hidden/a.JPG", "valid//a.JPG", "bad\0/a.JPG",
    ];
    await expect(resolveOriginalJpgs(root, invalid.map((relativePath) => ({ relativePath, size: 3 }))))
      .resolves.toEqual(invalid.map(() => null));
    await symlink(root, path.join(sandbox, "alias"));
    await expect(resolveOriginalJpgs(path.join(sandbox, "alias"), [{ relativePath: "valid/a.JPG" }])).resolves.toEqual([null]);
  });
});
