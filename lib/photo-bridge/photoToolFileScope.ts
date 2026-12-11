import { normalizeBridgeSelectionPath } from "./sharedSelection";

const prefix = "olivia-bridge:tool-files:";
const lifetimeMs = 30 * 60_000;

export function rememberBridgePhotoToolFiles(folderKey: string, paths: readonly string[]) {
  const id = crypto.randomUUID();
  sessionStorage.setItem(prefix + id, JSON.stringify({ folderKey, paths, expiresAt: Date.now() + lifetimeMs }));
  return id;
}

export function readBridgePhotoToolFiles(id: string, folderKey: string): string[] {
  const entry = JSON.parse(sessionStorage.getItem(prefix + id) ?? "null") as {
    folderKey?: string; paths?: unknown; expiresAt?: number;
  } | null;
  if (!entry || entry.folderKey !== folderKey || (entry.expiresAt ?? 0) <= Date.now()
    || !Array.isArray(entry.paths) || !entry.paths.length || entry.paths.some((path) => typeof path !== "string")) {
    throw new Error("보낸 사진 목록을 확인하지 못했습니다. Bridge에서 다시 보내 주세요.");
  }
  const paths = [...new Set(entry.paths.map(normalizeBridgeSelectionPath))];
  if (paths.some((path) => !path)) throw new Error("보낸 사진의 경로를 확인하지 못했습니다.");
  return paths;
}
