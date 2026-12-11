import {
  BRIDGE_FILE_ACTION_LIMIT,
  bridgeRenamedFileName,
  isBridgeActionFile,
  type BridgeRemoteFileAction,
} from "@/lib/photo-bridge/fileActions";
import { normalizeRemoteNasRelativePath } from "@/lib/remote-nas/path";
import { finiteNumber, safeLogText, safeWorkerRelativePath } from "./requestValidation";

function folderPath(value: unknown, label: string) {
  return normalizeRemoteNasRelativePath(safeWorkerRelativePath(safeLogText(value, label, 8_000), label));
}

export function normalizeBridgeFileRequestPayload(request: Record<string, unknown>): BridgeRemoteFileAction {
  const { action } = request;
  if (action !== "rename" && action !== "copy" && action !== "move" && action !== "trash") {
    throw new Error("Bridge 파일 작업을 확인해 주세요.");
  }
  if (!Array.isArray(request.files) || !request.files.length || request.files.length > BRIDGE_FILE_ACTION_LIMIT) {
    throw new Error("작업할 파일을 1~10,000개 사이로 선택해 주세요.");
  }
  const paths = new Set<string>();
  const files = request.files.map((item: unknown) => {
    if (!item || typeof item !== "object") throw new Error("작업할 사진 파일을 확인해 주세요.");
    const file = item as Record<string, unknown>;
    const relativePath = safeWorkerRelativePath(safeLogText(file.relativePath, "사진 파일 경로", 8_000), "사진 파일 경로");
    const parts = relativePath.split("/");
    if (parts.some((part) => part.startsWith(".")) || !isBridgeActionFile(parts.at(-1)!)) {
      throw new Error("Bridge에 표시되는 사진 또는 XMP 파일만 작업할 수 있습니다.");
    }
    const key = relativePath.normalize("NFC");
    if (paths.has(key)) throw new Error("같은 파일이 두 번 선택되었습니다.");
    paths.add(key);
    const size = finiteNumber(file.size, "파일 크기", 0, Number.MAX_SAFE_INTEGER, true);
    const lastModified = finiteNumber(file.lastModified, "파일 수정 시각", 0, Number.MAX_SAFE_INTEGER);
    if (size === undefined || lastModified === undefined) throw new Error("선택한 파일을 다시 확인해 주세요.");
    return { relativePath, size, lastModified };
  });
  const source = folderPath(request.source, "원본 폴더");
  if (action === "rename") {
    const renameStem = safeLogText(request.renameStem, "새 이름", 255);
    if (files.length !== 1) throw new Error("이름을 바꿀 파일 하나를 선택해 주세요.");
    bridgeRenamedFileName(files[0].relativePath.split("/").at(-1)!, renameStem);
    return { action, files, source, renameStem };
  }
  if (action === "trash") return { action, files, source };
  return { action, files, source, destination: folderPath(request.destination, "대상 폴더") };
}
