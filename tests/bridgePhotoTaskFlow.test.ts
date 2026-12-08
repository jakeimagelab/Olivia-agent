import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseBridgePhotoTask, type BridgePhotoTask } from "@/lib/olivia/capabilities/photoTaskKeywords";
import { findNamedBridgePhotoFolders, matchBridgePhotoFolders, type BridgePhotoFolder } from "@/lib/olivia/v2/toolExecutors/bridgePhotoFolders";
import { bridgeWholeFolderConfirmation, prepareBridgePhotoTurn } from "@/lib/olivia/v2/toolExecutors/bridgePhotoFlow";
import { bridgeChatFilterPaths } from "@/lib/photo-bridge/chatPhotoScope";
import type { BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import { createRunnerInvocation } from "@/lib/remote-jobs/node/workerRunnerInvocation";

const paths = ["A.JPG", "B.JPG", "C.JPG"];
const original: BridgeSelectionRow = {
  id: "saved", folder_key: "nas:root-2/Projects/2026/1201_벨라비타", nas_path: "root-2/Projects/2026/1201_벨라비타",
  local_label: "1201_벨라비타", client_id: null, workflow_run_id: null, updated_at: "2026-12-01T00:00:00Z", source: "adobe",
  selected_files: [paths[0]], ratings: { [paths[0]]: 5, [paths[1]]: 4, [paths[2]]: 5 }, color_labels: { [paths[0]]: 6, [paths[1]]: 6, [paths[2]]: 6 }, excluded: [paths[2]],
  selection_state: { fileCount: 3, manual: [], removed: [], oliviaRatings: {}, ratingEdits: {}, oliviaColors: {},
    adobeRatings: { [paths[0]]: 5, [paths[1]]: 4, [paths[2]]: 5 }, adobeColors: {},
    criteria: { view: "all", rating: 5, color: null }, selectedSizes: { "A.JPG": 3500, "B.JPG": 4200 },
  },
};

const nasFolder = (label: string, year: number, suffix = ""): BridgePhotoFolder => ({
  label, key: `nas:root-2/Projects/${year}/${label}${suffix}`, nasPath: `root-2/Projects/${year}/${label}${suffix}`,
});
const namedRequest = (folder: string): BridgePhotoTask => ({ task: "raw-match", folder, filter: { mode: "selection" }, options: {} });

describe("Bridge photo chat target resolution", () => {
  it("returns no candidates when all three catalogs miss", async () => {
    const sources = { saved: vi.fn(async () => []), nas: vi.fn(async () => []), linked: vi.fn(async () => []) };
    expect(await findNamedBridgePhotoFolders(namedRequest("없는 촬영"), sources)).toEqual([]);
    expect(sources.linked).toHaveBeenCalledOnce();
  });

  it("matches a single saved project across whitespace, punctuation and Unicode, preferring JPG전체", async () => {
    const root = nasFolder("1201_벨라비타(졸업공연)", 2026);
    const jpg = nasFolder(root.label.normalize("NFD"), 2026, "/JPG전체");
    const sources = { saved: vi.fn(async () => [root, jpg]), nas: vi.fn(async () => []), linked: vi.fn(async () => []) };
    const result = await findNamedBridgePhotoFolders(namedRequest("1201 벨라비타 졸업공연"), sources);
    expect(result).toEqual([jpg]);
    expect(sources.nas).not.toHaveBeenCalled();
  });

  it("keeps two similarly named shoots as separate candidates", async () => {
    const albums = [nasFolder("1201_벨라비타", 2026), nasFolder("1201_벨라비타", 2025)];
    const sources = { saved: async () => [], nas: async () => albums, linked: vi.fn(async () => []) };
    expect(await findNamedBridgePhotoFolders(namedRequest("1201 벨라비타"), sources)).toEqual(albums);
    expect(sources.linked).not.toHaveBeenCalled();
  });

  it("finds a linked shoot by its workflow client name", async () => {
    const linked = { ...nasFolder("1201 계약촬영", 2026), searchNames: ["서울온안과"] };
    expect(matchBridgePhotoFolders("서울온안과", [linked], "resize")).toEqual([linked]);
  });

  it("builds an exact, read-only photo scope from star and color filters", () => {
    expect(bridgeChatFilterPaths({ mode: "auto", rating: { value: 4, atLeast: false }, color: "red" }, original)).toEqual(["B.JPG"]);
    expect(bridgeChatFilterPaths({ mode: "auto", rating: { value: 4, atLeast: true }, color: "red" }, original)).toEqual(["A.JPG", "B.JPG"]);
    expect(bridgeChatFilterPaths({ mode: "selection", rating: { value: 4, atLeast: true } }, original)).toEqual(["A.JPG"]);
    expect(bridgeChatFilterPaths({ mode: "auto", color: "purple" }, original, { ratings: {}, colors: {}, purple: new Set(["B.JPG"]) })).toEqual(["B.JPG"]);
    expect(original.selected_files).toEqual(["A.JPG"]);
  });

  it("checks implicit folder expansion and the actual 500-photo threshold", () => {
    expect(bridgeWholeFolderConfirmation({ whole: true, count: 499, implicitWhole: false }, "resize")).toBe(false);
    expect(bridgeWholeFolderConfirmation({ whole: true, count: 500, implicitWhole: false }, "raw-match")).toBe(true);
    expect(bridgeWholeFolderConfirmation({ whole: true, count: 17, implicitWhole: true }, "tcut")).toBe(true);
    expect(bridgeWholeFolderConfirmation({ whole: false, count: 550, implicitWhole: false }, "resize")).toBe(false);
  });

  it("returns instructions, cancellation, and sequence confirmation without using the database", async () => {
    const from = vi.fn();
    const db = { from } as unknown as SupabaseClient;
    const context = { recentActions: [], revision: 0 };
    for (const reply of ["RAW 매칭 어떻게 해?", "리사이즈 하지마", "리사이즈하고 이름 바꿔"]) {
      const turn = await prepareBridgePhotoTurn({ db, context, request: parseBridgePhotoTask(reply), reply });
      expect(turn).toBeDefined();
      expect(turn?.start).toBeUndefined();
      if (reply.includes("하고")) expect(turn?.choices?.[0].label).toBe("이 순서로 진행");
    }
    expect(from).not.toHaveBeenCalled();
  });

  it("sends only the exact filtered JPGs to the existing RAW copy worker", async () => {
    const insert = vi.fn(() => ({
      select: () => ({ single: async () => ({ data: { id: "raw-copy", status: "QUEUED" } }) }),
    }));
    const db = {
      from(table: string) {
        if (table === "bridge_selections") {
          return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: original }) }) }) };
        }
        const active = { eq: () => active, in: () => active, limit: () => active, maybeSingle: async () => ({ data: null }) };
        return { select: () => active, insert };
      },
    } as unknown as SupabaseClient;
    const reply = "별4짜리 원본 복사해줘";
    const turn = await prepareBridgePhotoTurn({
      db, context: { revision: 0, recentActions: [], bridgeSelection: {
        folderKey: original.folder_key, selectionId: original.id, source: "adobe", selectedCount: 1,
      } }, request: parseBridgePhotoTask(reply), reply,
    });
    expect(turn?.message).toContain("어도비 ★4 1장");
    expect(insert).not.toHaveBeenCalled();
    await expect(turn?.start?.()).resolves.toMatchObject({ job: { id: "raw-copy", kind: "remote" } });
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      action: "PHOTO_BRIDGE_RAW_COPY",
      payload: expect.objectContaining({
        selectedJpgs: [{ name: "B.JPG", relativePath: "B.JPG", size: 4200, captureTimeMs: null }],
      }),
    }));
  });

  it("uses the existing classifier with a narrowing option and the existing XMP worker for JPG paths", () => {
    const job = { id: "test", action: "PHOTO_SORT", payload: { source_folder: "1201_벨라비타/JPG전체", only: "프로필", bridge_photo_paths: ["A.JPG"] } } as Parameters<typeof createRunnerInvocation>[0];
    const sort = createRunnerInvocation(job, "/repo");
    expect(sort?.args).toEqual(expect.arrayContaining(["--only", "프로필"]));
    expect(sort?.stdin).toBe('["A.JPG"]');
    const ratings = createRunnerInvocation({ ...job, action: "PHOTO_XMP_RATINGS", payload: { remote_path: "1201_벨라비타/JPG전체", bridge_jpg_only: true } }, "/repo");
    expect(ratings?.args).toContain("--bridge-jpg-only");
  });
});
