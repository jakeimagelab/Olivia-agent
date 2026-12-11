import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { resolvePhotoWorkPath } from "@/lib/person-select/sourceRoots";
import { copyOrMovePreservingMetadata, fileSystemEntryExists } from "@/lib/selectMatch/node/preservedFileOperation";
import { resolveDestinationDirectory, resolveSourceFile } from "@/lib/selectMatch/node/rawMatchPathResolution";
import { BRIDGE_TRASH_FOLDER, bridgeRenamedFileName, type BridgeFileActionResult } from "../fileActions";
import { normalizeBridgeFileRequestPayload } from "@/lib/remote-jobs/bridgeFileRequestPayload";

export async function executeBridgeFileAction(
  requested: Record<string, unknown>,
  options: { shouldCancel?: () => Promise<boolean>; onProgress?: (current: number, total: number, name: string) => Promise<void> },
): Promise<BridgeFileActionResult> {
  const { action, source, files, destination, renameStem } = normalizeBridgeFileRequestPayload(requested);
  const origin = await resolvePhotoWorkPath(source);
  const target = destination ? await resolvePhotoWorkPath(destination) : undefined;
  const trashBatch = action === "trash" ? `${BRIDGE_TRASH_FOLDER}/${randomUUID()}` : undefined;
  const failures: BridgeFileActionResult["failures"] = [];
  const planned: { source: string; destination: string; name: string; metadata: Stats }[] = [];
  const targets = new Set<string>();
  for (const file of files) {
    const original = await resolveSourceFile(origin.canonicalPath, file.relativePath, "선택한 파일");
    const stat = await lstat(original);
    if (stat.size !== file.size || Math.abs(stat.mtimeMs - file.lastModified) > 1) {
      throw new Error(`${path.basename(original)} 파일이 바뀌었습니다. 폴더를 다시 읽어 주세요.`);
    }
    const name = action === "rename" ? bridgeRenamedFileName(path.basename(original), renameStem ?? "") : path.basename(original);
    const relative = path.dirname(file.relativePath);
    const output = trashBatch ? relative === "." ? trashBatch : path.join(trashBatch, relative)
      : target?.canonicalPath ?? path.dirname(original);
    const key = path.join(output, name).normalize("NFC").toLowerCase();
    if (targets.has(key) || (!trashBatch && await fileSystemEntryExists(path.join(output, name)))) {
      throw new Error(`대상 폴더에 같은 이름의 파일이 있습니다. ${name}`);
    }
    targets.add(key);
    planned.push({ source: original, destination: output, name, metadata: stat });
  }

  let completed = 0;
  for (const item of planned) {
    if (await options.shouldCancel?.()) break;
    await options.onProgress?.(completed, planned.length, item.name);
    try {
      const current = await lstat(item.source);
      const original = item.metadata;
      if (current.ino !== original.ino || current.dev !== original.dev || current.size !== original.size
        || current.mtimeMs !== original.mtimeMs || current.ctimeMs !== original.ctimeMs) {
        throw new Error("작업 중 원본이 바뀌었습니다. 폴더를 다시 읽어 주세요.");
      }
      const directory = trashBatch
        ? await resolveDestinationDirectory(origin.canonicalPath, item.destination, "Bridge 휴지통")
        : item.destination;
      await copyOrMovePreservingMetadata({
        source: item.source, destinationDirectory: directory, destinationName: item.name,
        rejectExisting: true, move: action !== "copy", strictAttributes: true,
      });
      completed += 1;
    } catch (cause) {
      failures.push({ name: item.name, message: cause instanceof Error ? cause.message : "파일을 처리하지 못했습니다." });
    }
  }
  return {
    completed, failures, ...(trashBatch && completed ? { trashPath: path.join(origin.displayPath, trashBatch) } : {}),
  };
}
