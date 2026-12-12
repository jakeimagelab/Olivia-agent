import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizePhotoBrowseRequestPayload } from "@/lib/remote-jobs/photoBrowseRequestPayload";
import { lookupBridgeRawSearchFolder } from "@/lib/selectMatch/node/bridgeRawSearchFolders";
import { existingAllowedRoots } from "@/lib/selectMatch/node/rawMatchPathResolution";

vi.mock("@/lib/person-select/sourceRoots", async (original) => ({
  ...await original<typeof import("@/lib/person-select/sourceRoots")>(),
  getPersonSelectRoots: () => [],
}));
vi.mock("@/lib/selectMatch/node/rawMatchPathResolution", async (original) => ({
  ...await original<typeof import("@/lib/selectMatch/node/rawMatchPathResolution")>(),
  existingAllowedRoots: vi.fn(),
}));

const folderName = "1118_자람한방";
const relativePath = "R5/R5K05250.CR3";
const header = "RAW fixture signature";
const sample = {
  relativePath,
  size: header.length,
  headerSha256: createHash("sha256").update(header).digest("hex"),
};
const request = { folderName, samples: [sample] };

describe("RAW search folder drop", () => {
  let root: string;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(tmpdir(), "olivia-dropped-raw-")));
    vi.mocked(existingAllowedRoots).mockResolvedValue([root]);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function fixture(parent: string, bytes: string) {
    const folder = path.join(root, parent, folderName);
    const file = path.join(folder, relativePath);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
    return folder;
  }

  it("looks up the directory from a nested RAW sample, even when a different volume has the same names and sizes", async () => {
    const matching = await fixture("Workstation", header);
    await fixture("Agentstation", "X".repeat(header.length));
    const payload = normalizePhotoBrowseRequestPayload("LIST_FOLDER", { raw_folder_lookup: request });
    expect(payload).toEqual({ raw_folder_lookup: request });
    await expect(lookupBridgeRawSearchFolder(payload?.raw_folder_lookup)).resolves.toMatchObject({
      mode: "raw-search-drop", selection: { workerPath: matching },
    });
  });

  it("reports a missing path and does not treat an output folder as a source", async () => {
    await fixture("Selected_RAW_backup", header);
    await expect(lookupBridgeRawSearchFolder(request)).resolves.toEqual({ mode: "raw-search-drop", selection: null });
  });

  it("leaves identical copies on different volumes for the user to resolve", async () => {
    await fixture("Workstation", header);
    await fixture("Agentstation", header);
    await expect(lookupBridgeRawSearchFolder(request)).rejects.toThrow("후보가 여러 곳");
  });

  it("rejects paths outside the folder and inputs without a RAW signature", () => {
    for (const invalid of [[], [{ ...sample, relativePath: "../R5K05250.CR3" }], [{ ...sample, headerSha256: "" }]]) {
      expect(() => normalizePhotoBrowseRequestPayload("LIST_FOLDER", {
        raw_folder_lookup: { ...request, samples: invalid },
      })).toThrow();
    }
  });
});
