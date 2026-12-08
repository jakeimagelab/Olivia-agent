import { collectRenameSourceFiles } from "@/lib/photoRename/renamePlan";
import { transferFilesSafely, MetadataFileOperationError } from "@/lib/metadataSelect/fileOperations";
import { listStandaloneLocalJpgs } from "@/lib/photo-bridge/standalonePhotoSources";
import {
  FIRST_ROUND_JPG_DIRECTORY, FIRST_ROUND_JPG_LIMIT,
  isFirstRoundJpgName, matchFirstRoundJpgs, type FirstRoundJpgProgress,
} from "./firstRoundJpg";

export async function readFirstRoundJpgNames(folder: FileSystemDirectoryHandle) {
  const names = (await collectRenameSourceFiles(folder, true)).map(({ name }) => name).filter(isFirstRoundJpgName);
  if (!names.length) throw new Error("놓은 폴더에서 JPG 파일을 찾지 못했습니다.");
  if (names.length > FIRST_ROUND_JPG_LIMIT) throw new Error("1차작업본은 한 번에 JPG 10,000장까지 확인할 수 있습니다.");
  return names;
}

type ReadableDirectory = FileSystemDirectoryHandle & {
  keys(): AsyncIterableIterator<string>;
};

async function firstRoundDirectoryIfPresent(source: FileSystemDirectoryHandle) {
  try {
    return await source.getDirectoryHandle(FIRST_ROUND_JPG_DIRECTORY) as ReadableDirectory;
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotFoundError") return null;
    throw error;
  }
}

export async function moveFirstRoundJpgsInBrowser(
  source: FileSystemDirectoryHandle, names: readonly string[], onProgress?: FirstRoundJpgProgress,
) {
  const [candidates, output] = await Promise.all([listStandaloneLocalJpgs(source), firstRoundDirectoryIfPresent(source)]);
  const existing = [];
  if (output) for await (const name of output.keys()) existing.push(name);
  const { result, matches } = matchFirstRoundJpgs(names, candidates, existing);
  if (!matches.length) return result;

  const destination = output ?? await source.getDirectoryHandle(FIRST_ROUND_JPG_DIRECTORY, { create: true });
  for (const [index, { name, parent, handle }] of matches.entries()) {
    await onProgress?.(index, matches.length, name);
    try {
      await transferFilesSafely({
        transfers: [{ name, sourceDirectory: parent, sourceHandle: handle }],
        destination,
        deleteSources: true,
      });
      result.moved += 1;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "파일을 옮기지 못했습니다.";
      result.issues.push({ kind: "error", name, detail: error instanceof MetadataFileOperationError && error.rollbackFailures.length
        ? [detail, ...error.rollbackFailures].join(" · ") : detail });
    }
  }
  await onProgress?.(matches.length, matches.length, "1차보정본 이동 완료");
  return result;
}
