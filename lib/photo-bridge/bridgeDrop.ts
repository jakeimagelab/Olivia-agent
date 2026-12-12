import { bridgeFileKind } from "./bridgeFiles";

export const BRIDGE_DROP_READY = "olivia-bridge-drop-ready";
export const BRIDGE_DROP_FROM_FRAME = "olivia-bridge-drop-from-frame";
export const UNSUPPORTED_BRIDGE_DROP = "이 브라우저는 끌어다 놓기를 지원하지 않습니다. Bridge의 [폴더 열기]를 사용하세요.";
export const BRIDGE_DROP_READ_ERROR = "놓은 폴더를 읽지 못했습니다. 연결을 확인하고 다시 시도해 주세요.";

export type BridgeDrop =
  | { kind: "folders"; directories: FileSystemDirectoryHandle[] }
  | { kind: "photo"; file: FileSystemFileHandle };

type DropFileItem = DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };

export async function readBridgeDrop(transfer: Pick<DataTransfer, "items">): Promise<BridgeDrop | null> {
  const items = (Array.from(transfer.items) as DropFileItem[]).filter((item) => item.kind === "file");
  if (!items.length || items.some((item) => !item.getAsFileSystemHandle)) throw new Error(UNSUPPORTED_BRIDGE_DROP);

  // Start every handle read within the native drop event, before a dialog or async navigation.
  const results = await Promise.allSettled(items.map(async (item) => item.getAsFileSystemHandle!()));
  const directories: FileSystemDirectoryHandle[] = [];
  let photo: FileSystemFileHandle | undefined;
  for (const result of results) {
    if (result.status !== "fulfilled" || !result.value) continue;
    const handle = result.value;
    if (handle.kind === "directory") directories.push(handle as FileSystemDirectoryHandle);
    else if (!photo && bridgeFileKind(handle.name) !== "other") photo = handle as FileSystemFileHandle;
  }
  if (directories.length) return { kind: "folders", directories };
  if (photo) return { kind: "photo", file: photo };
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
  return null;
}

export function bridgeDropError(error: unknown) {
  return error instanceof Error && error.message === UNSUPPORTED_BRIDGE_DROP ? error.message : BRIDGE_DROP_READ_ERROR;
}

// Keep the handles in this tab while a dormant Bridge window mounts. The workspace consumes them once.
let pendingDrop: BridgeDrop | null = null;

export function hasStagedBridgeDrop() {
  return pendingDrop !== null;
}

export function stageBridgeDrop(drop: BridgeDrop) {
  pendingDrop = drop;
  window.dispatchEvent(new Event(BRIDGE_DROP_READY));
}

export function takeBridgeDrop() {
  const drop = pendingDrop;
  pendingDrop = null;
  return drop;
}
