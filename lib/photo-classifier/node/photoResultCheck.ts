import { readdir } from "node:fs/promises";
import path from "node:path";
import { JPG_PHOTO_EXTENSIONS } from "@/lib/photo-classifier/constants";
import { resolvePhotoWorkPath } from "@/lib/person-select/sourceRoots";
import { isDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";
import { getStorageRoots } from "./storageConfig";
import { JPG_INTEGRATED_DIRECTORY, JPG_RETOUCHED_DIRECTORY, SCENE_CLASSIFIED_DIRECTORY } from "./storageLayout";
import type { RunnerRoots } from "./types";

export type PhotoResultCheckProject = { id: string; status: string; source_relative_path: string; updated_at: string };

const RESULT_FOLDERS = new Set([JPG_INTEGRATED_DIRECTORY, JPG_RETOUCHED_DIRECTORY, SCENE_CLASSIFIED_DIRECTORY].map((name) => name.normalize("NFC")));
const isJpg = (name: string) => !name.startsWith(".") && JPG_PHOTO_EXTENSIONS.has(name.split(".").pop()?.toLowerCase() ?? "");

/** 폴더 안의 JPG 장수. 바로가기나 복사 중인 임시 파일이 섞여 있으면 확실하지 않아 오류로 끝낸다. */
async function countJpgs(directory: string, skipFolder: (name: string) => boolean = () => false): Promise<number> {
  let count = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || entry.name.endsWith(".olivia-part")) throw new Error(`확실하지 않은 항목이 있습니다: ${entry.name}`);
    if (entry.isDirectory()) { if (!skipFolder(entry.name.normalize("NFC"))) count += await countJpgs(path.join(directory, entry.name), skipFolder); }
    else if (entry.isFile() && isJpg(entry.name)) count += 1;
  }
  return count;
}

async function countFolder(parent: string, name: string): Promise<number> {
  const found = (await readdir(parent, { withFileTypes: true })).find((entry) => entry.isDirectory() && entry.name.normalize("NFC") === name.normalize("NFC"));
  return found ? countJpgs(path.join(parent, found.name)) : 0;
}

async function isAlreadyDone(project: PhotoResultCheckProject, roots: RunnerRoots): Promise<boolean> {
  const parts = project.source_relative_path.split("/").filter(Boolean);
  if (!parts.length || parts.some((part) => part === "." || part === ".." || part.includes("\0"))) return false;
  const external = /^root-\d+$/u.test(parts[0]);
  const source = external ? (await resolvePhotoWorkPath(parts.join("/"))).canonicalPath : path.join(roots.sourceRoot, ...parts);
  const prepared = await countFolder(source, JPG_INTEGRATED_DIRECTORY);
  if (!prepared) return false;
  if (project.status !== "MERGE_COMPLETED") {
    // 새 카드가 더 들어와 아직 옮기지 않은 JPG가 있으면 끝난 것이 아니다.
    return await countJpgs(source, (name) => RESULT_FOLDERS.has(name) || isDeliveredRoundFolder(name)) === 0;
  }
  if (external) return false;
  return await countFolder(path.join(roots.workRoot, ...parts), SCENE_CLASSIFIED_DIRECTORY) >= prepared;
}

/** 확인 목록의 폴더가 이미 정리돼 있는지 읽기만 한다. 폴더가 없거나 읽지 못하면 끝났다고 보지 않는다. */
export async function checkPhotoResults(projects: PhotoResultCheckProject[], roots: RunnerRoots = getStorageRoots()): Promise<{ ok: true; doneProjectIds: string[] }> {
  const doneProjectIds: string[] = [];
  for (const project of projects) {
    if (await isAlreadyDone(project, roots).catch(() => false)) doneProjectIds.push(project.id);
  }
  return { ok: true, doneProjectIds };
}
