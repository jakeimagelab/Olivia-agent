import type { BridgeRawCopyPayload } from "@/lib/selectMatch/bridgeRawCopyTypes";
import type { BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";

export const BRIDGE_LOCAL_WORKER_ID = "jake-macbookpro-01";

export function buildSavedBridgeRawCopy(selection: BridgeSelectionRow, localPath?: string): BridgeRawCopyPayload {
  const nasPath = localPath ? null : selection.nas_path;
  const localHint = localPath ?? selection.local_label.split(" / ").join("/");
  const directory = nasPath || localHint;
  const folderName = directory.split("/").at(-1);
  if (!folderName || !selection.selected_files.length) throw new Error("RAW 매칭할 셀렉이 없습니다.");

  const sizes = selection.selection_state.selectedSizes ?? {};
  const selectedJpgs = selection.selected_files.map((relativePath) => {
    const size = sizes[relativePath];
    if (!Number.isSafeInteger(size) || size <= 0) throw new Error("선택한 JPG 크기를 확인할 수 없습니다. 셀렉을 다시 저장해 주세요.");
    return { relativePath, size, name: relativePath.split("/").at(-1)!, captureTimeMs: null };
  });
  return {
    sourceKind: nasPath ? "nas" : "local",
    jpgRoot: { kind: "raw", projectKey: selection.folder_key, relativePath: directory, folderName },
    selectedJpgs,
  };
}
