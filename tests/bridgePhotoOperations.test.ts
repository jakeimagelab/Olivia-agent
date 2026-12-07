import { describe, expect, it } from "vitest";
import { bridgePhotoIntent, confirmsWholeBridgeFolder } from "@/lib/olivia/capabilities/bridgePhotoIntent";
import { planBridgePhotoOperation } from "@/lib/olivia/v2/toolExecutors/bridgePhotoOperations";
import { buildSavedBridgeRawCopy } from "@/lib/photo-bridge/node/savedRawCopy";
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

  it("requires folder-wide confirmation for resize and rename, while RAW always requires a selection", () => {
    const empty = { ...selection, selected_files: [] };
    expect(planBridgePhotoOperation("raw-match", empty)).not.toHaveProperty("execute");
    expect(planBridgePhotoOperation("resize", empty).confirmation).toMatchObject({ intent: "resize", id: selection.id });
    expect(planBridgePhotoOperation("rename", empty, true).href).toContain("whole=1");
    expect(planBridgePhotoOperation("jpg-prep", empty).message).toContain("목록 JPG 52장");
  });
});
