import { rmdir } from "node:fs/promises";
import path from "node:path";

import { normalizeNfc } from "@/lib/person-select/core";
import { PERSON_SELECT_RAW_OUTPUT_FOLDER } from "@/lib/person-select/rawMatchTypes";

export function resolvePersonSelectSourcePath(root: string, relativePath: string) {
  const candidate = path.resolve(
    root,
    relativePath.split(/[\\/]+/u).filter(Boolean).join(path.sep),
  );
  const relative = path.relative(root, candidate);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    if (relative === "") throw new Error("사진 파일 경로가 없습니다.");
    throw new Error("사진 파일이 촬영 폴더 밖을 가리킵니다.");
  }
  return candidate;
}

/** Remove only empty directories from this project's previous customer-folder layout. */
export async function removeEmptyLegacyRawFolders(input: {
  outputRoot: string;
  eventId: string;
  sourcePath: string;
  previousResult: unknown;
  ownerNames: readonly string[];
}) {
  if (!input.previousResult || typeof input.previousResult !== "object") return;
  const previous = input.previousResult as Record<string, unknown>;
  if (previous.mode !== "copy" || previous.eventId !== input.eventId
    || typeof previous.sourceRelativePath !== "string"
    || normalizeNfc(previous.sourceRelativePath) !== normalizeNfc(input.sourcePath)) return;

  const layout = previous.outputRelativePath;
  let names: readonly string[];
  if (layout === `${PERSON_SELECT_RAW_OUTPUT_FOLDER}/<이름>`) names = input.ownerNames;
  else if (layout === `${PERSON_SELECT_RAW_OUTPUT_FOLDER}/프로젝트`) names = ["프로젝트"];
  else return;

  for (const name of new Set(names)) {
    const folder = normalizeNfc(name).replace(/[\\/:*?"<>|\0]/g, "_").trim() || "이름없음";
    if (folder === "." || folder === "..") continue;
    try {
      await rmdir(path.join(input.outputRoot, folder));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST" && code !== "ENOTDIR") throw error;
    }
  }
}
