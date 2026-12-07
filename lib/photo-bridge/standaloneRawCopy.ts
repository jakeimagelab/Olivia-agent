import { collectRenameSourceFiles } from "@/lib/photoRename/renamePlan";
import { buildSavedBridgeRawCopy } from "@/lib/photo-bridge/rawCopyPayload";
import { isDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";
import type { BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import { remoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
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
  if (!whole && selection) return buildSavedBridgeRawCopy(selection, localPath);
  const directory = localPath || nasPath;
  const folderName = directory?.split("/").at(-1);
  if (!directory || !folderName) throw new Error("작업 폴더를 확인할 수 없습니다.");
  if (!whole) throw new Error("먼저 Bridge에서 RAW 매칭할 사진을 골라 주세요.");
  const selectedJpgs: BridgeRawCopyPayload["selectedJpgs"] = [];
  if (localPath) {
    if (!root) throw new Error("이 브라우저에서 원본 폴더 접근 권한을 다시 연결해 주세요.");
    const sources = await collectRenameSourceFiles(root, true);
    for (const { path, name, handle } of sources) {
      if (!/\.jpe?g$/iu.test(name) || skipDirectoryPath(path)) continue;
      const file = await handle.getFile();
      selectedJpgs.push({ name, relativePath: path, size: file.size, captureTimeMs: null });
    }
  } else {
    const pending = [nasPath!];
    while (pending.length) {
      const folder = await remoteWorkerNasDataSource.listFolder(pending.pop()!);
      for (const entry of folder.entries) {
        const relativePath = entry.path.slice(directory.length + 1);
        if (!entry.path.startsWith(`${directory}/`) || skipDirectoryPath(relativePath)) continue;
        if (entry.kind === "directory") {
          if (!isExcludedDirectory(entry.name)) pending.push(entry.path);
        } else if (/\.jpe?g$/iu.test(entry.name) && entry.sizeBytes !== null) {
          selectedJpgs.push({ name: entry.name, relativePath, size: entry.sizeBytes, captureTimeMs: null });
        }
      }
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

function isExcludedDirectory(name: string) {
  return name.toLowerCase() === "selected_raw" || isDeliveredRoundFolder(name.normalize("NFC"));
}

function skipDirectoryPath(path: string) {
  return path.split("/").slice(0, -1).some(isExcludedDirectory);
}
