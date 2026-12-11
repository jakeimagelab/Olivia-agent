import { readBridgeFolderTrail, readBridgeRecentFolders } from "@/lib/photo-bridge/recentFolder";
import { isCameraGeneratedFolderName } from "@/lib/photo-classifier/departmentResolver";
import { bridgeChatFilterPaths } from "@/lib/photo-bridge/chatPhotoScope";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import { listStandaloneLocalJpgs } from "@/lib/photo-bridge/standalonePhotoSources";
import { normalizeBridgeSelectionPath, type BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import { findBridgeMarkSidecar, hasPurpleAdobeLabel, readBridgeMarkFromXmpText } from "@/lib/selectMatch/bridgeMarkReader";
import type { BridgeColorLabels } from "@/lib/photo-bridge/labels";

export async function readLocalChatScope(
  root: FileSystemDirectoryHandle,
  task: Pick<BridgeChatTaskHandoff, "filter" | "localMarks" | "selectedPaths" | "count" | "sizes" | "confirmWhole">,
  row: BridgeSelectionRow | null,
  whole: boolean,
  options?: { allowEmpty?: boolean; signal?: AbortSignal; namesOnly?: boolean },
) {
  options?.signal?.throwIfAborted();
  const sources = await listStandaloneLocalJpgs(root, task.localMarks ? undefined : task.selectedPaths);
  options?.signal?.throwIfAborted();
  const inventory = new Map(sources.map((source) => [normalizeBridgeSelectionPath(source.path), source]));
  if (whole && task.count !== undefined && inventory.size !== task.count) {
    throw new Error("확인한 뒤 폴더의 사진 수가 바뀌었습니다. 작업을 다시 요청해 주세요.");
  }

  let paths = task.selectedPaths ?? [...inventory.keys()];
  if (task.localMarks) {
    const ratings: Record<string, number> = {};
    const colors: BridgeColorLabels = {};
    const purple = new Set<string>();
    const photos = [...inventory.entries()];
    const batchSize = 6;
    for (let offset = 0; offset < photos.length; offset += batchSize) {
      options?.signal?.throwIfAborted();
      await Promise.all(photos.slice(offset, offset + batchSize).map(async ([path, { handle, parent, name }]) => {
        const basename = name.replace(/\.[^.]+$/u, "");
        const sidecar = await findBridgeMarkSidecar(parent, basename);
        const xmp = await sidecar?.text() ?? "";
        const sidecarMark = readBridgeMarkFromXmpText(xmp);
        const hasMark = sidecarMark.rating || sidecarMark.colorLabel || hasPurpleAdobeLabel(xmp);
        options?.signal?.throwIfAborted();
        const text = hasMark ? xmp : await (await handle.getFile()).slice(0, 1024 * 1024).text();
        const mark = hasMark ? sidecarMark : readBridgeMarkFromXmpText(text);
        if (mark.rating) ratings[path] = mark.rating;
        if (mark.colorLabel) colors[path] = mark.colorLabel;
        if (hasPurpleAdobeLabel(text)) purple.add(path);
      }));
    }
    paths = bridgeChatFilterPaths(task.filter, row, { ratings, colors, purple });
  }
  if (!paths.length && !options?.allowEmpty) throw new Error("조건에 맞는 JPG가 없습니다.");
  if (whole && !task.confirmWhole && paths.length >= 500) throw new Error("폴더에 사진이 500장 이상 있습니다. 채팅에서 작업 범위를 다시 확인해 주세요.");
  const sizes: Record<string, number> = {};
  if (options?.namesOnly) return { paths, sizes };
  for (const path of paths) {
    options?.signal?.throwIfAborted();
    const entry = inventory.get(path);
    if (!entry) throw new Error(`${path} 파일을 현재 폴더에서 찾지 못했습니다.`);
    const file = await entry.handle.getFile();
    const expected = task.sizes?.[path];
    if (expected !== undefined && file.size !== expected) throw new Error(`${path} 파일이 확인한 사진과 다릅니다.`);
    sizes[path] = file.size;
  }
  options?.signal?.throwIfAborted();
  return { paths, sizes };
}

export function isLocalJpgPreparationChild(name: string) {
  return /^jpg(?:\s*전체|원본)?$/iu.test(name) || isCameraGeneratedFolderName(name);
}

export async function bridgeLocalShootingRoot(directory: FileSystemDirectoryHandle) {
  if (!isLocalJpgPreparationChild(directory.name)) return directory;
  const [lastTrail, recent] = await Promise.all([readBridgeFolderTrail(), readBridgeRecentFolders()]);
  for (const trail of [lastTrail ?? [], ...recent.map((entry) => entry.trail)]) {
    if (!trail.length) continue;
    const current = trail.findIndex((entry) => entry.handle === directory);
    const last = current >= 0 ? trail[current] : trail.at(-1);
    if (!last || !(await directory.isSameEntry(last.handle))) continue;
    const root = trail.slice(0, current >= 0 ? current : trail.length - 1).findLast((entry) => !isLocalJpgPreparationChild(entry.name));
    if (root) return root.handle;
  }
  throw new Error("JPG 정리에는 촬영 폴더 전체 권한이 필요합니다. Bridge에서 상위 촬영 폴더를 열어 주세요.");
}
