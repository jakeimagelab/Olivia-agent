import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizePhotoBrowseRequestPayload } from "@/lib/remote-jobs/photoBrowseRequestPayload";
import { lookupBridgeRawSearchFolder } from "@/lib/selectMatch/node/bridgeRawSearchFolders";
import { existingAllowedRoots } from "@/lib/selectMatch/node/rawMatchPathResolution";

const listing = vi.hoisted(() => ({ concurrent: 0, peak: 0 }));
const nas = vi.hoisted(() => ({ connected: true }));

vi.mock("@/lib/remote-jobs/node/nasMount", async (original) => ({
  ...await original<typeof import("@/lib/remote-jobs/node/nasMount")>(),
  isNasConnected: async () => nas.connected,
}));

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async readdir(...args: Parameters<typeof fs.readdir>) {
      if (typeof args[0] === "string" && path.basename(args[0]).startsWith("stuck-backup")) return new Promise<never>(() => undefined);
      if (!(typeof args[0] === "string" && path.basename(args[0]).startsWith("slow-smb-"))) return fs.readdir(...args);
      listing.concurrent += 1;
      listing.peak = Math.max(listing.peak, listing.concurrent);
      try {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return await fs.readdir(...args);
      } finally {
        listing.concurrent -= 1;
      }
    },
  };
});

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
    nas.connected = true;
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

  it("says the NAS is disconnected instead of calling the folder missing", async () => {
    nas.connected = false;
    await expect(lookupBridgeRawSearchFolder(request)).rejects.toThrow("맥스튜디오에 NAS(BackUp(RAID))가 연결돼 있지 않아요");
    await fixture("Workstation", header);
    await expect(lookupBridgeRawSearchFolder(request)).resolves.toMatchObject({ mode: "raw-search-drop", selection: expect.anything() });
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

  // 2026-12-24 사용자 리포트: 폴더를 이미 찾고도 모든 저장소를 끝까지 뒤져 "지연"으로 실패했다.
  it("answers soon after the folder is found even when another drive never finishes listing", async () => {
    const matching = await fixture("Workstation", header);
    await mkdir(path.join(root, "Agentstation", "stuck-backup"), { recursive: true });
    const started = Date.now();
    await expect(lookupBridgeRawSearchFolder(request)).resolves.toMatchObject({ selection: { workerPath: matching } });
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it("overlaps slow folder listings in bounded batches while locating the same RAW folder", async () => {
    const matching = await fixture("Workstation", header);
    await Promise.all(Array.from({ length: 12 }, (_, index) => mkdir(path.join(root, "slow-smb-" + index))));
    listing.peak = 0;
    await expect(lookupBridgeRawSearchFolder(request)).resolves.toMatchObject({ selection: { workerPath: matching } });
    expect(listing.peak).toBe(4);
    expect(listing.concurrent).toBe(0);
  });

  it("rejects paths outside the folder and inputs without a RAW signature", () => {
    for (const invalid of [[], [{ ...sample, relativePath: "../R5K05250.CR3" }], [{ ...sample, headerSha256: "" }]]) {
      expect(() => normalizePhotoBrowseRequestPayload("LIST_FOLDER", {
        raw_folder_lookup: { ...request, samples: invalid },
      })).toThrow();
    }
  });
});
