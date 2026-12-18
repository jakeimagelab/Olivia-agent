import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { collectLocalPersonSelectFileList, collectLocalPersonSelectFolder, originalFolderSummary } from "@/lib/person-select/localImport";
import { buildPersonSelectFolderManifest } from "@/lib/person-select/imagePaging";
import { loadOriginalFolders, saveOriginalFolders, validateOriginalFolders } from "@/lib/person-select/server/originalFolders";
import { scanPersonFolders, scanPersonSelectFolders, scanProjectFolder } from "@/scripts/person-select-import";

function directory(name: string, children: Record<string, FileSystemDirectoryHandle | null>): FileSystemDirectoryHandle {
  return {
    name, kind: "directory",
    async *entries() {
      for (const [key, child] of Object.entries(children)) {
        yield [key, child ?? { kind: "file", getFile: async () => new File(["jpeg"], key) }];
      }
    },
  } as unknown as FileSystemDirectoryHandle;
}

function list(paths: string[]) {
  return paths.map((path) => ({ webkitRelativePath: "촬영/" + path, name: path.split("/").at(-1) })) as unknown as FileList;
}

describe("original folder round trip", () => {
  it("keeps root, deep, same-name photos and empty branches through the folder picker and manifest", async () => {
    const root = directory("촬영", {
      "cover.jpg": null,
      A: directory("A", { "실내": directory("실내", { "001.JPG": null, "file.CR3": null }) }),
      B: directory("B", { "실내": directory("실내", { "001.JPG": null }) }),
      "비움": directory("비움", { "다음": directory("다음", {}) }),
      "2차보정본": directory("2차보정본", { "01.jpg": null }),
      ".hidden": directory(".hidden", { "private.jpg": null }),
    });
    const { scan } = await collectLocalPersonSelectFolder(root, "project");
    expect(scan.files.map((item) => item.relativePath).sort()).toEqual(["A/실내/001.JPG", "B/실내/001.JPG", "cover.jpg", "2차보정본/01.jpg", ".hidden/private.jpg"].sort());
    expect(scan.folderCount).toBe(8);
    const rows = scan.files.map(({ relativePath }, i) => ({ id: String(i), source_rel_path: relativePath, sort_order: i }));
    rows.push({ id: "later", source_rel_path: "A/실내/저녁/001.JPG", sort_order: 4 });
    const manifest = buildPersonSelectFolderManifest(rows, scan.additionalFolders);
    expect(manifest).toMatchObject({ totalCount: 6, rootPhotoCount: 1 });
    expect(manifest.folders.map((folder) => [folder.path, folder.depth, folder.directCount, folder.totalCount])).toEqual([
      [".hidden", 0, 1, 1], ["2차보정본", 0, 1, 1],
      ["A", 0, 0, 2], ["A/실내", 1, 1, 2], ["A/실내/저녁", 2, 1, 1],
      ["B", 0, 0, 1], ["B/실내", 1, 1, 1], ["비움", 0, 0, 0], ["비움/다음", 1, 0, 0],
    ]);
    expect(manifest.folders.at(-1)?.representativeImageId).toBeNull();
  });

  it("agrees across webkitdirectory and the native picker without losing the actual JPG directory name", async () => {
    const paths = ["김서연/A.jpg", "김서연/jPg/1/2/A.jpg", "김서연/JPG원본/A.jpg", "그룹1/sub/A.jpg", "개인2/A.jpg", "김서연/2차보정본/A.jpg"];
    const tree = directory("촬영", {
      김서연: directory("김서연", {
        "A.jpg": null, jPg: directory("jPg", { "1": directory("1", { "2": directory("2", { "A.jpg": null }) }) }),
        JPG원본: directory("JPG원본", { "A.jpg": null }),
        "2차보정본": directory("2차보정본", { "A.jpg": null }),
      }),
      그룹1: directory("그룹1", { sub: directory("sub", { "A.jpg": null }) }), 개인2: directory("개인2", { "A.jpg": null }),
    });
    for (const { scan } of [collectLocalPersonSelectFileList(list(paths), "person-folders"), await collectLocalPersonSelectFolder(tree, "person-folders")]) {
      expect(scan.files.map((item) => item.relativePath).sort()).toEqual([...paths].sort());
      expect(scan.files.filter((item) => item.ownerName === "김서연")).toHaveLength(4);
      expect(scan.files.filter((item) => item.ownerName === null)).toHaveLength(2);
      expect(scan.groupFolders).toEqual(["그룹1"]);
      expect(scan.unnamedFolders).toEqual(["개인2"]);
    }
  });

  it("imports unmapped school folders without granting access to an unrelated person or group", () => {
    const paths = ["선생님프로필/선생님프로필_김서연/1/실내/01.jpeg", "담임선생님/담임선생님_2반/1/담임/01.jpeg", "학생사진/김서연/1/02.jpg"];
    const { scan } = collectLocalPersonSelectFileList(list(paths), "school");
    expect(scan.files).toHaveLength(3);
    expect(scan.files).toContainEqual(expect.objectContaining({ ownerName: "김서연", relativePath: paths[0] }));
    expect(scan.files).toContainEqual(expect.objectContaining({ ownerGroup: "2반", relativePath: paths[1] }));
    expect(scan.skippedFolders).toEqual([]);
    expect(scan.files).toContainEqual(expect.objectContaining({ ownerName: null, ownerGroup: null, relativePath: paths[2] }));
    expect(scan.additionalFolders).toEqual([]);
  });

  it("walks real worker folders recursively including delivered rounds without following symbolic links", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "original-folder-test-"));
    try {
      const paths = ["cover.jpg", "김서연/001.jpg", "김서연/JPG전체/사진/001.jpg", "김서연/실내/1/001.jpg", "김서연/실내/1/raw.CR3", "김서연/1차보정본/001.jpg"];
      for (const file of paths) {
        await mkdir(path.dirname(path.join(root, file)), { recursive: true });
        await writeFile(path.join(root, file), "file");
      }
      await mkdir(path.join(root, "김서연/빈 폴더"));
      await symlink(root, path.join(root, "김서연/link"), "dir");
      const folders: string[] = [];
      const project = await scanProjectFolder(root, undefined, folders);
      expect(project.map((file) => file.relPath).sort()).toEqual(paths.filter((name) => !name.endsWith(".CR3")).sort());
      expect(originalFolderSummary(project.map((file) => file.relPath), folders).additionalFolders).toEqual(["김서연/빈 폴더"]);
      const person = await scanPersonFolders(root);
      expect(person.files.map((file) => file.relPath).sort()).toEqual(project.map((file) => file.relPath).sort());
      expect(person.files.filter((file) => file.ownerName === "김서연")).toHaveLength(4);
      const schoolPath = "선생님프로필/선생님프로필_김서연/실내/깊이/1.jpeg";
      await mkdir(path.dirname(path.join(root, schoolPath)), { recursive: true });
      await writeFile(path.join(root, schoolPath), "file");
      const school = await scanPersonSelectFolders(root, [{ folder: "선생님프로필", category: "profile", owner: "person" }]);
      expect(school).toHaveLength(project.length + 1);
      expect(school).toContainEqual(expect.objectContaining({ ownerName: "김서연", relPath: schoolPath }));
      await expect(scanProjectFolder(root, AbortSignal.abort())).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps distinct directory names including spaces, mixed case and literal punctuation", () => {
    const paths = ["A", "a", " A", "A ", "100%_촬영(1)"];
    const manifest = buildPersonSelectFolderManifest(paths.map((folder, i) => ({
      id: String(i), source_rel_path: `${folder}/001.jpg`, sort_order: i,
    })));
    expect(manifest.folders.map(({ path }) => path)).toEqual(paths);
  });

  it("stores supplemental paths once per layout and rejects absolute or traversal paths", async () => {
    const objects = new Map<string, string>();
    const upload = vi.fn(async (key: string, json: string) => { objects.set(key, json); return { error: null }; });
    const download = async (key: string) => objects.has(key)
      ? { data: new Blob([objects.get(key)!]), error: null } : { data: null, error: { status: 404 } };
    const db = { storage: { from: () => ({ upload, download }) } } as unknown as SupabaseClient;
    await saveOriginalFolders(db, "event", "project", ["A/비움"]);
    await saveOriginalFolders(db, "event", "project", ["A/비움", "B/비움"]);
    await saveOriginalFolders(db, "event", "project", ["B/비움"]);
    expect(await loadOriginalFolders(db, "event", "project")).toEqual(["A/비움", "B/비움"]);
    expect(await loadOriginalFolders(db, "event", "school")).toEqual([]);
    expect(upload).toHaveBeenCalledTimes(2);
    for (const folder of ["a/../b", "/absolute", "C:\\private"]) {
      expect(() => validateOriginalFolders([folder])).toThrow();
    }
    expect(validateOriginalFolders(["학생사진/학생1", "a/.hidden", "a/1차보정본"])).toHaveLength(3);
  });
});

it("recognizes every directory even with no photos, for every import mode", async () => {
  const root = directory("촬영", { "단체사진": directory("단체사진", {
    ".빈폴더": directory(".빈폴더", { "개인1": directory("개인1", {}) }),
  }) });
  for (const layout of ["school", "person-folders", "project"] as const) {
    const { scan } = await collectLocalPersonSelectFolder(root, layout);
    expect(scan.files).toEqual([]);
    expect(scan.additionalFolders).toEqual(["단체사진", "단체사진/.빈폴더", "단체사진/.빈폴더/개인1"]);
  }
});

it("keeps an identical tree across modes, including mixed formats and repeated names", () => {
  const paths = ["표지.png", "A팀/실내/001.jpg", "A팀/야외/001.jpg", "B팀/개인사진/추가촬영/003.jpg",
    "단체사진/004.jpg", "_분류/1차보정본/원본.webp", "개인1/숨김/.보관/사진.heic", "학생사진/01.avif"];
  for (const layout of ["school", "person-folders", "project"] as const) {
    const { scan } = collectLocalPersonSelectFileList(list(paths), layout);
    expect(scan.files.map((file) => file.relativePath).sort()).toEqual([...paths].sort());
    expect(scan.folderCount).toBe(13);
  }
});
