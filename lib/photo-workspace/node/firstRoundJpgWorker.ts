import { readdir } from "node:fs/promises";
import path from "node:path";
import { resolvePhotoWorkPath } from "@/lib/person-select/sourceRoots";
import { JPG_INTEGRATED_DIRECTORY } from "@/lib/photo-classifier/node/storageLayout";
import { isDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";
import { isHiddenSystemFile } from "@/lib/photo/extensions";
import { copyOrMovePreservingMetadata, fileSystemEntryExists } from "@/lib/selectMatch/node/preservedFileOperation";
import { resolveDestinationDirectory, resolveExistingDestinationDirectory, resolveSourceFile } from "@/lib/selectMatch/node/rawMatchPathResolution";
import {
  FIRST_ROUND_JPG_DIRECTORY, isFirstRoundJpgName, matchFirstRoundJpgs,
  type FirstRoundJpgPayload, type FirstRoundJpgProgress,
} from "../firstRoundJpg";

async function listUnprocessedJpgs(directory: string) {
  const jpgs: { name: string; path: string }[] = [];
  const pending = [directory];
  while (pending.length) {
    const parent = pending.pop()!;
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      if (isHiddenSystemFile(entry.name)) continue;
      const absolute = path.join(parent, entry.name);
      if (entry.isDirectory() && !isDeliveredRoundFolder(entry.name)) pending.push(absolute);
      if (entry.isFile() && isFirstRoundJpgName(entry.name)) jpgs.push({ name: entry.name, path: path.relative(directory, absolute) });
    }
  }
  return jpgs;
}

export async function moveFirstRoundJpgsOnWorker(payload: FirstRoundJpgPayload, {
  onProgress, shouldCancel,
}: { onProgress?: FirstRoundJpgProgress; shouldCancel?: () => Promise<boolean> } = {}) {
  await onProgress?.(0, 0, "JPG전체에서 같은 파일명을 확인 중");
  const { canonicalPath } = await resolvePhotoWorkPath(payload.source_relative_path);
  const jpgs = await resolveExistingDestinationDirectory(canonicalPath, JPG_INTEGRATED_DIRECTORY, "JPG전체");
  if (!jpgs) throw new Error("JPG전체 폴더가 없습니다. 이 촬영 폴더의 JPG 정리를 먼저 완료해 주세요.");

  const [candidates, output] = await Promise.all([
    listUnprocessedJpgs(jpgs),
    resolveExistingDestinationDirectory(jpgs, FIRST_ROUND_JPG_DIRECTORY, "1차보정본"),
  ]);
  const existing = output ? await readdir(output) : [];
  const { matches, result } = matchFirstRoundJpgs(payload.reference_names, candidates, existing);
  if (!matches.length || await shouldCancel?.()) return result;

  const destination = output ?? await resolveDestinationDirectory(jpgs, FIRST_ROUND_JPG_DIRECTORY, "1차보정본");
  for (const [index, match] of matches.entries()) {
    if (await shouldCancel?.()) return result;
    await onProgress?.(index, matches.length, match.name);
    try {
      const source = await resolveSourceFile(jpgs, match.path, "정리된 JPG");
      if (await fileSystemEntryExists(path.join(destination, match.name))) {
        result.issues.push({ kind: "conflict", name: match.name, detail: "1차보정본에 같은 이름이 있습니다." });
        continue;
      }
      await copyOrMovePreservingMetadata({ source, destinationDirectory: destination, move: true, strictAttributes: true });
      result.moved += 1;
    } catch (error) {
      result.issues.push({ kind: "error", name: match.name, detail: error instanceof Error ? error.message : "파일을 옮기지 못했습니다." });
    }
  }
  await onProgress?.(matches.length, matches.length, "1차보정본 이동 완료");
  return result;
}
