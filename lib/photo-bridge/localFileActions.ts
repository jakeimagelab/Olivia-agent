import {
  MetadataFileOperationError,
  transferFilesSafely,
  type FileOperationProgress,
  type MetadataFileTransfer,
} from "@/lib/metadataSelect/fileOperations";
import type { BridgeJpgFile } from "./bridgeFiles";
import { BRIDGE_TRASH_FOLDER, bridgeRenamedFileName, type BridgeFileAction, type BridgeFileActionResult } from "./fileActions";

type LocalAction = {
  action: BridgeFileAction;
  files: readonly BridgeJpgFile[];
  folder: FileSystemDirectoryHandle;
  destination?: FileSystemDirectoryHandle;
  renameStem?: string;
  onProgress?: FileOperationProgress;
};

export async function applyBridgeLocalFileAction({ action, files, folder, destination, renameStem, onProgress }: LocalAction): Promise<BridgeFileActionResult> {
  const transfers: MetadataFileTransfer[] = [];
  let trashPath: string | undefined;
  if (action === "trash") {
    const trash = await folder.getDirectoryHandle(BRIDGE_TRASH_FOLDER, { create: true });
    const batch = await trash.getDirectoryHandle(crypto.randomUUID(), { create: true });
    destination = batch;
    trashPath = `${folder.name}/${BRIDGE_TRASH_FOLDER}/${batch.name}`;
  }

  for (const file of files) {
    const { handle, parentHandle } = file;
    if (!handle || !parentHandle) throw new Error("실제 파일이 들어 있는 폴더를 먼저 열어 주세요.");
    let target = action === "rename" ? parentHandle : destination;
    if (!target) throw new Error("대상 폴더를 선택해 주세요.");
    if (action === "trash") {
      for (const part of file.relativeDirectory.split("/").filter(Boolean)) {
        target = await target.getDirectoryHandle(part, { create: true });
      }
    }
    const name = action === "rename" ? bridgeRenamedFileName(handle.name, renameStem ?? "") : handle.name;
    transfers.push({
      name,
      sourceName: handle.name,
      sourceDirectory: parentHandle,
      sourceHandle: handle,
      destinationDirectory: target,
      expectedSource: { size: file.size, lastModified: file.lastModified },
    });
  }
  if (!transfers.length) throw new Error("작업할 파일을 선택해 주세요.");

  try {
    await transferFilesSafely({
      transfers, destination: transfers[0].destinationDirectory!, deleteSources: action !== "copy", onProgress,
    });
  } catch (cause) {
    if (cause instanceof MetadataFileOperationError && cause.rollbackFailures.length) {
      throw new Error(`${cause.message} 복원 상태: ${cause.rollbackFailures.join(" · ")}`, { cause });
    }
    throw cause;
  }
  return { completed: transfers.length, failures: [], ...(trashPath ? { trashPath } : {}) };
}
