import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { bridgePhotoIntent, confirmsWholeBridgeFolder } from "@/lib/olivia/capabilities/bridgePhotoIntent";
import { planBridgePhotoOperation, resolveBridgePhotoTarget } from "@/lib/olivia/v2/toolExecutors/bridgePhotoOperations";
import { buildSavedBridgeRawCopy } from "@/lib/photo-bridge/rawCopyPayload";
import { authorizeChatJpgPreparation, takeChatJpgPreparation } from "@/lib/photo-bridge/chatJpgPreparation";
import type { BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";

const selection: BridgeSelectionRow = {
  id: "s1", folder_key: "nas:root-1/촬영/JPG전체", nas_path: "root-1/촬영/JPG전체", local_label: "1205 촬영",
  source: "both", selected_files: ["카메라/R5K05250.JPG"], ratings: {}, color_labels: {}, excluded: [],
  updated_at: "2026-12-07T15:00:00.000Z", client_id: null, workflow_run_id: null,
  selection_state: {
    fileCount: 52, selectedSizes: { "카메라/R5K05250.JPG": 4500 },
    criteria: { rating: 5, color: null, view: "all" }, manual: [], removed: [],
    oliviaRatings: {}, ratingEdits: {}, oliviaColors: {}, adobeRatings: {}, adobeColors: {},
  },
};

describe("Olivia Bridge commands", () => {
  it("uses exact user commands and leaves named or navigation requests to the existing flow", () => {
    expect(bridgePhotoIntent("고른 거 RAW 매칭해")).toBe("raw-match");
    expect(bridgePhotoIntent("JPG 분류해")).toBe("jpg-prep");
    expect(bridgePhotoIntent("리사이즈해")).toBe("resize");
    expect(bridgePhotoIntent("이름 바꿔")).toBe("rename");
    expect(bridgePhotoIntent("RAW 매칭 화면 열어줘")).toBeUndefined();
    expect(bridgePhotoIntent("서울온안과 사진 RAW 매칭해")).toBeUndefined();
    expect(confirmsWholeBridgeFolder("전체로 진행")).toBe(true);
    expect(confirmsWholeBridgeFolder("응")).toBe(false);
  });

  it("queues exact project-relative JPGs for capture-time verification by the existing worker", () => {
    expect(buildSavedBridgeRawCopy(selection)).toMatchObject({
      sourceKind: "nas",
      jpgRoot: { relativePath: "root-1/촬영/JPG전체" },
      selectedJpgs: [{ name: "R5K05250.JPG", relativePath: "카메라/R5K05250.JPG", size: 4500, captureTimeMs: null }],
    });
    expect(planBridgePhotoOperation("raw-match", selection).message).toContain("★5 1장 RAW 매칭");
    expect(() => buildSavedBridgeRawCopy({ ...selection, selected_files: ["other.JPG"] })).toThrow("크기");
  });

  it("plans and queues 52 exact Bridge JPG paths without resolving a folder by name", async () => {
    const names = Array.from({ length: 52 }, (_, index) => `카드/R5K${String(5250 + index)}.JPG`);
    const stored = {
      ...selection, selected_files: names,
      selection_state: { ...selection.selection_state, selectedSizes: Object.fromEntries(names.map((name) => [name, 4500])) },
    };
    const eq = vi.fn();
    const insert = vi.fn(() => ({
      select: () => ({ single: async () => ({ data: { id: "test-job", status: "QUEUED" }, error: null }) }),
    }));
    const db = {
      from(table: string) {
        if (table === "bridge_selections") return {
          select: () => ({ eq: (...args: unknown[]) => {
            eq(...args);
            return { maybeSingle: async () => ({ data: stored, error: null }) };
          } }),
        };
        expect(table).toBe("remote_jobs");
        const query = {
          eq: () => query, in: () => query, limit: () => query,
          maybeSingle: async () => ({ data: null, error: null }),
        };
        return { select: () => query, insert };
      },
    } as unknown as SupabaseClient;
    const scope = { folderKey: stored.folder_key, selectionId: stored.id, selectedCount: 52, source: stored.source };
    const target = await resolveBridgePhotoTarget(db, { recentActions: [], revision: 0, bridgeSelection: scope });
    expect(eq).toHaveBeenCalledWith("folder_key", scope.folderKey);
    const plan = planBridgePhotoOperation("raw-match", target!);
    expect(plan.message).toContain("★5 52장 RAW 매칭");
    await expect(plan.execute?.(db)).resolves.toMatchObject({ jobId: "test-job" });
    const submitted = insert.mock.calls[0] as unknown as [{ action: string; payload: { selectedJpgs: { relativePath: string }[] } }];
    expect(submitted[0].action).toBe("PHOTO_BRIDGE_RAW_COPY");
    expect(submitted[0].payload.selectedJpgs.map(({ relativePath }) => relativePath)).toEqual(names);
  });

  it("requires folder-wide confirmation for resize and rename, while RAW always requires a selection", () => {
    const empty = { ...selection, selected_files: [] };
    expect(planBridgePhotoOperation("raw-match", empty)).not.toHaveProperty("execute");
    expect(planBridgePhotoOperation("resize", empty).confirmation).toMatchObject({ intent: "resize", id: selection.id });
    expect(planBridgePhotoOperation("rename", empty, true).href).toContain("whole=1");
    expect(planBridgePhotoOperation("jpg-prep", empty).message).toContain("목록 JPG 52장");
  });

  it("authorizes local JPG preparation once for the exact folder and job, only from chat", () => {
    const items = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    });
    try {
      const local = { ...selection, nas_path: null, folder_key: "local:42bef5d1-259e-4185-955f-a2e3482cd470/촬영" };
      const chat = planBridgePhotoOperation("jpg-prep", local);
      expect(chat.authorizeLocalJpgPrep).toBe(true);
      const route = new URL(chat.href!, "https://olivia.local");
      expect(takeChatJpgPreparation(route)).toBe(false);
      authorizeChatJpgPreparation(chat.href!);
      const changed = new URL(route);
      changed.searchParams.set("selection", "different");
      expect(takeChatJpgPreparation(changed)).toBe(false);
      changed.searchParams.set("selection", local.id);
      changed.searchParams.set("local", local.folder_key);
      expect(takeChatJpgPreparation(changed)).toBe(false);
      expect(takeChatJpgPreparation(route)).toBe(true);
      expect(takeChatJpgPreparation(route)).toBe(false);
      expect(planBridgePhotoOperation("jpg-prep", selection).authorizeLocalJpgPrep).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
