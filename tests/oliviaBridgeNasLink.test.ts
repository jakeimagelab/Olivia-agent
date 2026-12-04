import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bridgeNasTrailMatches, compareBridgeNasSignatures, linkedNasRawSearchFolder, normalizeBridgeNasLinkRequest,
  readBridgeNasFolderSignature, requireMappedBridgeNasPhotos, resolveBridgeNasFindResult, verifyBridgeNasPhotoSource,
  type BridgeNasFindRequest,
} from "@/lib/photo-bridge/nasFolderLink";
import { lookupBridgeNasFolder } from "@/lib/photo-bridge/node/nasFolderLink";
import { findBridgeNasFolderLink } from "@/lib/photo-bridge/recentFolder";
import { resolvePhotoWorkPath } from "@/lib/person-select/sourceRoots";
import { stageProjectJpgToWorkStorage } from "@/lib/photo-classifier/node/photoJpgCopy";
import { resolveColorMatchFolder } from "@/lib/photo-edit/node/colorMatchFiles";
import { normalizeRemoteJobRequestPayload } from "@/lib/remote-jobs/requestPayload";
import { executeWorkerBuiltIn } from "@/lib/remote-jobs/node/workerBuiltIns";
import { createRunnerInvocation } from "@/lib/remote-jobs/node/workerRunnerInvocation";
import { consumePhotoRetouchHandoff, storePhotoRetouchHandoff } from "@/lib/photo-retouch/handoff";

vi.mock("node:fs/promises", async (loadOriginal) => {
  const filesystem = await loadOriginal<typeof import("node:fs/promises")>();
  return { ...filesystem, readdir: vi.fn(filesystem.readdir) };
});

type Entry = string | { name: string; children: Entry[] };

async function signature(entries: Entry[]) {
  return readBridgeNasFolderSignature(entries, async function* (items) {
    for (const entry of items) {
      yield typeof entry === "string" ? { name: entry, file: true } : { name: entry.name, directory: entry.children };
    }
  }, () => true);
}

const projectName = "1121_촬영";
const sceneName = "본공연";
const photoName = "사진.JPG";
const sourceSignature = [{ name: sceneName, children: [photoName] }, "DSC_001.ARW", "._ignored.JPG"];
const remoteSelection = { path: `root-0/${projectName}`, displayPath: `사진 / ${projectName}`, rootName: "PERSON_SELECT_ROOTS" };

describe("Bridge NAS folder connection", () => {
  it("checks NFC path suffix, nested folder names and separate JPG/RAW counts", async () => {
    expect(bridgeNasTrailMatches([projectName, sceneName], ["사진", projectName.normalize("NFD"), sceneName])).toBe(true);
    expect(bridgeNasTrailMatches([projectName, sceneName], ["사진", "다른 촬영", sceneName])).toBe(false);
    const local = await signature(sourceSignature);
    expect(local).toEqual({ folders: [sceneName], jpgCount: 1, rawCount: 1, sample: ["DSC_001.ARW", `${sceneName}/${photoName}`], complete: true });
    const nas = await signature(["DSC_001.ARW", { name: sceneName.normalize("NFD"), children: [photoName.normalize("NFD")] }]);
    expect(compareBridgeNasSignatures(local, nas)).toBe("exact");
    expect(compareBridgeNasSignatures(local, { ...nas, folders: ["리허설"] })).toBe("different");
    expect(compareBridgeNasSignatures(local, { ...nas, jpgCount: 2, rawCount: 0 })).toBe("different");
    expect(compareBridgeNasSignatures(local, { ...nas, sample: ["DSC_002.ARW", `${sceneName}/${photoName}`] })).toBe("different");
    expect(compareBridgeNasSignatures(local, { ...nas, complete: false })).toBe("unverified");
  });

  it("makes a repeatable sample of up to 50 names including both formats", async () => {
    const names = Array.from({ length: 70 }, (_, index) => `IMG_${index}.JPG`);
    const files = [...names, "FINAL.CR3"];
    const local = await signature(files);
    expect(local.sample).toHaveLength(50);
    expect(local.sample).toContain("FINAL.CR3");
    expect(local.sample).toEqual((await signature(files.toReversed())).sample);
  });

  it("offers exact and unverified candidates and asks for a choice when the result is ambiguous", () => {
    const exact = { selection: remoteSelection, match: "exact" } as const;
    expect(resolveBridgeNasFindResult({ mode: "find", candidates: [exact], complete: true })).toBe("linked");
    expect(resolveBridgeNasFindResult({ mode: "find", candidates: [exact], complete: false })).toBe("choose");
    expect(resolveBridgeNasFindResult({ mode: "find", candidates: [exact, { ...exact, match: "different", selection: { ...remoteSelection, path: `root-1/${projectName}` } }], complete: true })).toBe("choose");
    expect(resolveBridgeNasFindResult({ mode: "find", candidates: [{ ...exact, match: "unverified" }], complete: false })).toBe("choose");
    expect(resolveBridgeNasFindResult({ mode: "find", candidates: [{ ...exact, match: "different" }], complete: true })).toBe("missing");
    expect(resolveBridgeNasFindResult({ mode: "find", candidates: [], complete: true })).toBe("missing");
  });

  it("remembers by actual folder handle and keeps the child path", async () => {
    const current = { kind: "directory", name: sceneName } as FileSystemDirectoryHandle;
    const unrelated = { name: sceneName, isSameEntry: async () => false, resolve: async () => null } as unknown as FileSystemDirectoryHandle;
    const ancestor = { name: projectName, resolve: async (entry: FileSystemHandle) => entry === current ? [sceneName] : null } as unknown as FileSystemDirectoryHandle;
    const links = [{ directory: unrelated, selection: { ...remoteSelection, path: "root-0/다른 폴더" } }, { directory: ancestor, selection: remoteSelection }];
    expect(await findBridgeNasFolderLink(current, links)).toEqual({ selection: remoteSelection, childNames: [sceneName] });
    expect(await findBridgeNasFolderLink({ ...current }, links)).toBeUndefined();
  });

  it("searches RAW in the same shoot when the verified JPG folder is inside JPG전체", () => {
    const jpgFolder = { ...remoteSelection, path: `${remoteSelection.path}/JPG전체/씬`, displayPath: `${remoteSelection.displayPath} / JPG전체 / 씬` };
    expect(linkedNasRawSearchFolder(jpgFolder)).toEqual(remoteSelection);
    const storageJpgFolder = { ...remoteSelection, path: "root-0/JPG전체", displayPath: "사진 / JPG전체" };
    expect(linkedNasRawSearchFolder(storageJpgFolder)).toBe(storageJpgFolder);
  });
});

describe("Bridge NAS worker", () => {
  let fixture: string | undefined;

  async function createFixture() {
    fixture = await realpath(await mkdtemp(path.join(tmpdir(), "olivia-nas-link-")));
    const nas = path.join(fixture, "NAS");
    const work = path.join(fixture, "Agentstation");
    const project = path.join(nas, projectName.normalize("NFD"));
    const scene = path.join(project, sceneName.normalize("NFD"));
    await Promise.all([mkdir(scene, { recursive: true }), mkdir(work)]);
    await Promise.all([writeFile(path.join(scene, photoName.normalize("NFD")), "test jpg"), writeFile(path.join(project, "DSC_001.ARW"), "test raw")]);
    vi.stubEnv("OLIVIA_PERSON_SELECT_ROOTS", JSON.stringify([nas]));
    vi.stubEnv("SOURCE_ROOT", nas);
    return { nas, work, project, scene };
  }

  afterEach(async () => {
    vi.unstubAllEnvs();
    if (fixture) await rm(fixture, { recursive: true, force: true });
  });

  it("searches recent NAS paths first and surfaces differently configured same-name folders", async () => {
    const { nas, project } = await createFixture();
    const request: BridgeNasFindRequest = {
      mode: "find", trail: [projectName], signature: await signature(sourceSignature),
      recentPaths: [`root-0/${path.basename(project)}`],
    };
    const first = await lookupBridgeNasFolder(request);
    expect(first).toMatchObject({ mode: "find", complete: true, candidates: [{ match: "exact" }] });
    if (first.mode !== "find") throw new Error("Expected NAS search result");
    expect(resolveBridgeNasFindResult(first)).toBe("linked");
    await mkdir(path.join(nas, "other", projectName), { recursive: true });
    const found = await lookupBridgeNasFolder(request);
    expect(found).toMatchObject({ mode: "find", complete: true, candidates: [{ match: "exact" }, { match: "different" }] });
    if (found.mode !== "find") throw new Error("Expected NAS search result");
    expect(resolveBridgeNasFindResult(found)).toBe("choose");
  });

  it("finds the matching JPG전체 before scanning unrelated projects or archives", async () => {
    const { nas, project } = await createFixture();
    const jpgRoot = path.join(project, "JPG전체");
    const scene = path.join(jpgRoot, sceneName.normalize("NFD"));
    await mkdir(scene, { recursive: true });
    await writeFile(path.join(scene, photoName), "test jpg");
    await mkdir(path.join(nas, "1001_다른 촬영", "JPG전체", "다른 장면"), { recursive: true });
    await Promise.all(Array.from({ length: 170 }, (_, index) => mkdir(path.join(nas, "archive", String(index), "unrelated", "empty"), { recursive: true })));

    const found = await lookupBridgeNasFolder({
      mode: "find", trail: ["JPG전체"], signature: await signature([{ name: sceneName, children: [photoName] }]), recentPaths: [],
    });
    expect(found).toMatchObject({ mode: "find", complete: true, candidates: [{ match: "exact" }, { match: "different" }] });
    if (found.mode !== "find") throw new Error("Expected NAS search result");
    expect(found.candidates[0].selection.path.normalize("NFC")).toBe(`root-0/${projectName}/JPG전체`);
    expect(resolveBridgeNasFindResult(found)).toBe("choose");
  });

  it("follows the known scene path suffix without expanding unrelated branches", async () => {
    const { nas, project } = await createFixture();
    const scene = path.join(project, "JPG전체", sceneName.normalize("NFD"));
    await mkdir(scene, { recursive: true });
    await writeFile(path.join(scene, photoName), "test jpg");
    await Promise.all(Array.from({ length: 170 }, (_, index) => mkdir(path.join(nas, "archive", String(index), "unrelated", sceneName), { recursive: true })));

    const found = await lookupBridgeNasFolder({
      mode: "find", trail: ["JPG전체", sceneName], signature: await signature([photoName]), recentPaths: [],
    });
    expect(found).toMatchObject({ mode: "find", complete: true, candidates: [{ match: "exact" }] });
    if (found.mode !== "find") throw new Error("Expected NAS search result");
    expect(resolveBridgeNasFindResult(found)).toBe("linked");
  });

  it("searches the configured photo source root when it is separate from the person-select roots", async () => {
    const { work } = await createFixture();
    const relativePath = "행사/JPG전체";
    const folder = path.join(work, relativePath);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, photoName), "test jpg");
    vi.stubEnv("SOURCE_ROOT", work);

    const found = await lookupBridgeNasFolder({
      mode: "find", trail: relativePath.split("/"), signature: await signature([photoName]), recentPaths: [],
    });
    expect(found).toMatchObject({ mode: "find", complete: true, candidates: [{ match: "exact" }] });
    if (found.mode !== "find") throw new Error("Expected NAS search result");
    expect(found.candidates[0].selection.path.normalize("NFC")).toBe(relativePath);
    expect(resolveBridgeNasFindResult(found)).toBe("linked");
  });

  it("finds a deep active RAID project from a worker hint and resolves it for browsing and photo tools", async () => {
    const { nas } = await createFixture();
    const backup = path.resolve(nas, "../BackUp(RAID)");
    const relativeProjectPath = `Projects/2026/${projectName}/R5`;
    const relativeJpgPath = `${relativeProjectPath}/JPG전체`;
    const jpgFolder = path.join(backup, relativeJpgPath);
    await mkdir(jpgFolder, { recursive: true });
    await writeFile(path.join(jpgFolder, photoName), "test jpg");
    await mkdir(path.join(nas, "JPG전체"));
    vi.stubEnv("OLIVIA_PERSON_SELECT_ROOTS", JSON.stringify([nas, backup]));
    vi.stubEnv("OLIVIA_BRIDGE_NAS_RECENT_PATHS", `root-1/${relativeJpgPath}`);
    vi.mocked(readdir).mockClear();

    const found = await lookupBridgeNasFolder({
      mode: "find", trail: ["JPG전체"], signature: await signature([photoName]), recentPaths: [],
    });
    expect(found.mode).toBe("find");
    if (found.mode !== "find") throw new Error("Expected NAS search result");
    const { selection } = found.candidates[0];
    expect(resolveBridgeNasFindResult(found)).toBe("choose");
    expect(selection.path.normalize("NFC")).toBe(`root-1/${relativeJpgPath}`);
    expect(found.candidates[0].match).toBe("exact");
    expect(vi.mocked(readdir).mock.calls.filter(([directory]) => String(directory).normalize("NFC") === jpgFolder)).toHaveLength(1);
    const rawFolder = linkedNasRawSearchFolder(selection);
    expect((await resolvePhotoWorkPath(rawFolder.path)).canonicalPath.normalize("NFC")).toBe(path.join(backup, relativeProjectPath));
    const colorFolder = await resolveColorMatchFolder(selection.path, true);
    expect(colorFolder.canonicalPath.normalize("NFC")).toBe(jpgFolder);
    expect(colorFolder.virtualPath(`${jpgFolder}_색맞춤`)).toBe(`root-1/${relativeJpgPath}_색맞춤`);

    const action = "PERSON_SELECT_LIST_FOLDER";
    const options = { workerId: "test-worker" };
    const list = (payload: Record<string, unknown>) =>
      executeWorkerBuiltIn({ action, payload: normalizeRemoteJobRequestPayload(action, payload) }, options);
    await expect(list({ root: true, folders_only: true })).resolves.toMatchObject({
      entries: [{ path: "root-0" }, { path: "root-1", displayName: "BackUp(RAID)" }],
    });
    await expect(list({ remote_path: selection.path })).resolves.toMatchObject({
      entries: [{ displayName: photoName, type: "file" }],
    });
  });

  it("maps actual NAS spelling and never substitutes another relative path with the same basename", async () => {
    const { project } = await createFixture();
    const request = { mode: "map", basePath: `root-0/${path.basename(project)}`, childNames: [sceneName], photoPaths: [photoName, `다른장면/${photoName}`] };
    const mapped = await lookupBridgeNasFolder(request);
    if (mapped.mode !== "map") throw new Error("Expected NAS mapping result");
    expect(mapped.selection.path.normalize("NFC")).toBe(`root-0/${projectName}/${sceneName}`);
    expect(mapped.photoPaths.map((file) => file?.normalize("NFC") ?? null)).toEqual([photoName, null]);
    expect(() => requireMappedBridgeNasPhotos(mapped)).toThrow("사진 1장");
    expect(() => normalizeBridgeNasLinkRequest({ ...request, childNames: [".."] })).toThrow();
    expect(() => normalizeBridgeNasLinkRequest({ ...request, photoPaths: ["../사진.JPG"] })).toThrow();
  });

  it("reuses the folder search to verify all 240 JPGs when the remembered R5 points to RAW", async () => {
    const { project } = await createFixture();
    const raw = path.join(project, "R5");
    const jpg = path.join(project, "JPG전체", "R5");
    const photos = Array.from({ length: 240 }, (_, index) => `R5K${index.toString().padStart(5, "0")}.JPG`);
    await Promise.all([mkdir(raw), mkdir(jpg, { recursive: true })]);
    await Promise.all([writeFile(path.join(raw, "R5K00000.CR3"), "raw"), ...photos.map(name => writeFile(path.join(jpg, name), "jpg"))]);
    const folder = { ...remoteSelection, path: `root-0/${path.basename(project)}/R5` };
    const map = async (selection: typeof folder) => {
      const result = await lookupBridgeNasFolder({ mode: "map", basePath: selection.path, childNames: [], photoPaths: photos });
      if (result.mode !== "map") throw new Error("Expected NAS mapping result");
      return result;
    };
    const local = await signature(photos);
    const find = async () => {
      const result = await lookupBridgeNasFolder({ mode: "find", trail: ["R5"], signature: local, recentPaths: [folder.path] });
      if (result.mode !== "find") throw new Error("Expected NAS search result");
      return result;
    };

    expect((await map(folder)).photoPaths).toEqual(photos.map(() => null));
    const verified = await verifyBridgeNasPhotoSource(folder, map, find);
    expect(verified.folder.path.normalize("NFC")).toBe(`${remoteSelection.path}/JPG전체/R5`);
    expect(verified.source.selection.path).toBe(verified.folder.path);
    expect(verified.source.photoPaths).toEqual(photos);
  });

  it("does not switch a remembered link to a JPG folder in another shoot", async () => {
    const folder = { ...remoteSelection, path: `${remoteSelection.path}/R5` };
    const other = { ...remoteSelection, path: "root-0/다른 촬영/JPG전체/R5" };
    const mapPhotos = vi.fn(async () => ({ mode: "map" as const, selection: folder, photoPaths: [null] }));

    await expect(verifyBridgeNasPhotoSource(folder, mapPhotos, async () => ({
      mode: "find", candidates: [{ match: "exact", selection: other }], complete: true,
    }))).rejects.toThrow("사진 1장");
    expect(mapPhotos).toHaveBeenCalledTimes(1);
  });

  it("halts classification before staging when a selected NAS file is missing", async () => {
    const { nas, work, project } = await createFixture();
    const result = await stageProjectJpgToWorkStorage({
      sourceRelativePath: `root-0/${path.basename(project)}`, destinationRelativePath: "분류작업",
      bridgePhotoPaths: [`${sceneName}/${photoName}`, "누락.JPG"], roots: { sourceRoot: nas, workRoot: work },
    });
    expect(result).toMatchObject({ ok: false, copiedCount: 0, error: expect.stringContaining("사진 1장") });
    expect(await readdir(work)).toEqual([]);
  });

  it("stages only the confirmed relative JPG path in the separate classification work folder", async () => {
    const { nas, work, project, scene } = await createFixture();
    await writeFile(path.join(project, photoName.normalize("NFD")), "same file name in a different folder");
    const result = await stageProjectJpgToWorkStorage({
      sourceRelativePath: `root-0/${path.basename(project)}`, destinationRelativePath: "분류작업",
      bridgePhotoPaths: [`${sceneName}/${photoName}`], roots: { sourceRoot: nas, workRoot: work }, minFreeBytes: 0,
    });
    expect(result).toMatchObject({ ok: true, copiedCount: 1, rawCopiedCount: 0 });
    const stagedJpgs = await readdir(path.join(work, "분류작업", "JPG전체"));
    expect(stagedJpgs.map((name) => name.normalize("NFC"))).toEqual([sceneName]);
    expect(await readdir(scene)).toHaveLength(1);
    expect(await readdir(project)).toHaveLength(3);
  });

  it("keeps the exact relative selections through the classification and color runner requests", () => {
    const photoPaths = ["사진.JPG", `다른장면/${photoName}`.normalize("NFD")];
    const sort = normalizeRemoteJobRequestPayload("PHOTO_SORT", { source_folder: remoteSelection.path, bridge_photo_paths: photoPaths });
    expect(createRunnerInvocation({ action: "PHOTO_SORT", payload: sort }, "/project")).toMatchObject({ args: expect.arrayContaining(["--bridge-photo-paths-stdin"]), stdin: JSON.stringify(photoPaths) });
    const color = normalizeRemoteJobRequestPayload("PHOTO_COLOR_MATCH", { source_path: remoteSelection.path, exact_selection: true, selected_file_names: photoPaths });
    expect(createRunnerInvocation({ action: "PHOTO_COLOR_MATCH", payload: color }, "/project")).toMatchObject({ args: expect.arrayContaining(["--exact-selection-stdin"]), stdin: JSON.stringify(photoPaths) });
    const values = new Map<string, string>();
    const storage = { setItem: values.set.bind(values), getItem: (key: string) => values.get(key) ?? null, removeItem: values.delete.bind(values) };
    const handoff = { sourcePath: remoteSelection.path, selectedFileNames: photoPaths, exactSelection: true };
    expect(consumePhotoRetouchHandoff(storage, storePhotoRetouchHandoff(storage, handoff))).toEqual(handoff);
  });
});
