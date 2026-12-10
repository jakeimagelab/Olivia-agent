import { afterEach, describe, expect, it, vi } from "vitest";

import * as search from "@/lib/photo-bridge/browserNasLink";
import type { BridgePhotoToolTarget } from "@/lib/photo-bridge/photoToolLink";
import { resolveRawMatchNas } from "@/lib/photo-bridge/resolveRawMatchNas";
import * as sources from "@/lib/photo-bridge/standalonePhotoSources";
import { prepareStandaloneRawCopy } from "@/lib/photo-bridge/standaloneRawCopy";
import { remoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
import type { RemoteNasFolderResult, RemoteNasSelection } from "@/lib/remote-nas/types";

const project = "1118_자람한방";
const nfdProject = project.normalize("NFD");
const localPath = project + "/JPG전체";
const jpg = "카메라/촬영_01.JPG";
const nasJpg = jpg.normalize("NFD");
const expectedSize = 1234;
const target: BridgePhotoToolTarget = {
  folderKey: "local:6c277476-9792-4660-8af2-c3dfe97569f3/" + localPath, localPath, root: null,
  row: {
    id: "saved", folder_key: "local:6c277476-9792-4660-8af2-c3dfe97569f3/" + localPath,
    local_label: nfdProject + " / JPG전체".normalize("NFD"), nas_path: null, source: "adobe",
    client_id: null, workflow_run_id: null, selected_files: [jpg], ratings: {}, color_labels: {}, excluded: [], updated_at: "",
    selection_state: { selectedSizes: { [jpg]: expectedSize }, criteria: { view: "all", color: null, rating: 5 },
      manual: [], removed: [], oliviaRatings: {}, adobeRatings: {}, ratingEdits: {}, oliviaColors: {}, adobeColors: {} },
  },
};
const selectionAt = (path: string): RemoteNasSelection => ({ path, displayPath: path.normalize("NFC"), rootName: "Workstation(M.2SSD)" });
const nas = selectionAt(nfdProject + "/" + "JPG전체".normalize("NFD"));

function stubNasFiles(size: number) {
  const listFolder = vi.fn(async (folder: string): Promise<RemoteNasFolderResult> => ({
    ...selectionAt(folder), connection: { macStudio: "online", nas: "connected", source: "worker" }, readOnly: true,
    entries: [{ kind: "file", name: nasJpg.split("/").at(-1)!, path: folder + "/" + nasJpg.split("/").at(-1)!,
      displayName: "촬영_01.JPG", displayPath: folder + "/촬영_01.JPG", sizeBytes: size, modifiedAt: null }],
  }));
  vi.spyOn(sources, "bridgePhotoNasSource").mockReturnValue({ listRoot: vi.fn(), listFolder });
  return listFolder;
}

afterEach(() => vi.restoreAllMocks());

describe("RAW NAS lookup without a saved link", () => {
  it("routes a saved selection through the matching NAS JPGs without a local folder handle", async () => {
    const map = vi.spyOn(remoteWorkerNasDataSource, "lookupBridgeFolder")
      .mockResolvedValue({ mode: "map", selection: nas, photoPaths: [nasJpg] });
    const listFolder = stubNasFiles(expectedSize);
    const searchByTrail = vi.spyOn(search, "findNasFolderByTrail");
    const signal = new AbortController().signal;
    const found = await resolveRawMatchNas(target, localPath, true, signal);
    expect(map).toHaveBeenCalledWith({ mode: "map", basePath: nfdProject, childNames: ["JPG전체".normalize("NFD")], photoPaths: [jpg] }, signal);
    expect(listFolder).toHaveBeenCalledWith(nas.path + "/" + "카메라".normalize("NFD"), { signal });
    expect(searchByTrail).not.toHaveBeenCalled();
    expect(found).toEqual({ selection: nas, wholeFolderVerified: false, photoPaths: [nasJpg] });
    const { payload } = await prepareStandaloneRawCopy({
      root: null, selection: target.row, localPath, nasPath: found?.selection.path, nasPhotoPaths: found?.photoPaths, whole: false,
    });
    expect(payload).toMatchObject({ sourceKind: "nas", jpgRoot: { relativePath: nas.path },
      selectedJpgs: [{ relativePath: nasJpg, size: expectedSize }] });
  });

  it("does not link a folder containing different JPG sizes", async () => {
    vi.spyOn(remoteWorkerNasDataSource, "lookupBridgeFolder").mockResolvedValue({ mode: "map", selection: nas, photoPaths: [nasJpg] });
    vi.spyOn(search, "findNasFolderByTrail").mockResolvedValue({
      mode: "find", candidates: [{ selection: nas, match: "unverified" }], complete: true,
    });
    stubNasFiles(expectedSize + 1);
    await expect(resolveRawMatchNas(target, localPath, true, new AbortController().signal)).resolves.toBeUndefined();
  });

  it("leaves two verified archive candidates unresolved", async () => {
    const first = selectionAt("root-1/Projects/2026/" + localPath);
    const second = selectionAt("root-1/Projects/2025/" + localPath);
    vi.spyOn(remoteWorkerNasDataSource, "lookupBridgeFolder")
      .mockRejectedValueOnce(new Error("Primary photo folder missing"))
      .mockResolvedValueOnce({ mode: "map", selection: first, photoPaths: [nasJpg] })
      .mockResolvedValueOnce({ mode: "map", selection: second, photoPaths: [nasJpg] });
    vi.spyOn(search, "findNasFolderByTrail").mockResolvedValue({
      mode: "find", candidates: [first, second].map((selection) => ({ selection, match: "unverified" })), complete: true,
    });
    stubNasFiles(expectedSize);
    await expect(resolveRawMatchNas(target, localPath, true, new AbortController().signal)).resolves.toBeUndefined();
  });

  it("keeps the saved selection scope separate from whole-folder matching", async () => {
    const map = vi.spyOn(remoteWorkerNasDataSource, "lookupBridgeFolder");
    await expect(resolveRawMatchNas(target, localPath, false, new AbortController().signal)).resolves.toBeUndefined();
    expect(map).not.toHaveBeenCalled();
  });
});
