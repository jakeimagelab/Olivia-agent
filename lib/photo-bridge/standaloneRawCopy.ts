import { buildSavedBridgeRawCopy } from "@/lib/photo-bridge/rawCopyPayload";
import { listStandaloneLocalJpgs, listStandaloneNasJpgs } from "@/lib/photo-bridge/standalonePhotoSources";
import type { BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import type { BridgeRawCopyPayload } from "@/lib/selectMatch/bridgeRawCopyTypes";

export async function prepareStandaloneRawCopy({
  selection, root, localPath, nasPath, whole,
}: {
  selection: BridgeSelectionRow | null;
  root: FileSystemDirectoryHandle | null;
  localPath?: string;
  nasPath?: string;
  whole: boolean;
}): Promise<BridgeRawCopyPayload> {
  if (!whole && selection) {
    const selectedFiles = selection.selected_files;
    const selectedSizes = { ...selection.selection_state.selectedSizes };
    const unread = selectedFiles.filter((file) => !selectedSizes[file]);
    if (unread.length && localPath && root) {
      for (const { path, handle } of await listStandaloneLocalJpgs(root, unread)) {
        selectedSizes[path.normalize("NFC")] = (await handle.getFile()).size;
      }
    } else if (unread.length && !localPath && nasPath) {
      const missingSizes = new Set(unread);
      for (const { path, size } of await listStandaloneNasJpgs(nasPath)) {
        const key = path.normalize("NFC");
        if (missingSizes.has(key)) selectedSizes[key] = size;
      }
    }
    return buildSavedBridgeRawCopy({
      ...selection, nas_path: nasPath ?? selection.nas_path,
      selection_state: { ...selection.selection_state, selectedSizes },
    }, localPath);
  }
  const directory = localPath || nasPath;
  const folderName = directory?.split("/").at(-1);
  if (!directory || !folderName) throw new Error("작업 폴더를 확인할 수 없습니다.");
  if (!whole) throw new Error("먼저 Bridge에서 RAW 매칭할 사진을 골라 주세요.");
  const selectedJpgs: BridgeRawCopyPayload["selectedJpgs"] = [];
  if (localPath) {
    if (!root) throw new Error("이 브라우저에서 원본 폴더 접근 권한을 다시 연결해 주세요.");
    for (const { path, name, handle } of await listStandaloneLocalJpgs(root)) {
      const file = await handle.getFile();
      selectedJpgs.push({ name, relativePath: path, size: file.size, captureTimeMs: null });
    }
  } else {
    for (const { path, name, size } of await listStandaloneNasJpgs(directory)) {
      selectedJpgs.push({ name, relativePath: path, size, captureTimeMs: null });
    }
  }
  if (!selectedJpgs.length) throw new Error("RAW 매칭에 사용할 JPG를 찾지 못했습니다.");
  if (selectedJpgs.length > 10_000) throw new Error("한 번에 RAW 매칭할 JPG는 10,000장 이하로 나눠 주세요.");
  return {
    sourceKind: localPath ? "local" : "nas",
    jpgRoot: { kind: "raw", projectKey: selection?.folder_key ?? directory, folderName, relativePath: directory },
    selectedJpgs,
  };
}
