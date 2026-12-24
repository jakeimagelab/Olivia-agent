import { isBridgeSceneTask, type BridgePhotoTask } from "@/lib/photo-bridge/chatPhotoTask";
import { bridgeChatFilterPaths, bridgeChatTargetLabel } from "@/lib/photo-bridge/chatPhotoScope";
import { nasBridgeSelectionKey, normalizeBridgeSelectionPath } from "@/lib/photo-bridge/sharedSelection";
import { listStandaloneNasJpgs } from "@/lib/photo-bridge/standalonePhotoSources";
import { loadRemoteBridgeRatings } from "@/lib/photo-bridge/remoteRatings";
import { isCameraGeneratedFolderName } from "@/lib/photo-classifier/departmentResolver";
import type { BridgeColorLabels } from "@/lib/photo-bridge/labels";
import { bridgeNasFolderSource, type ResolvedBridgePhotoFolder } from "./bridgePhotoFolders";
import { internalFetcher } from "./http";

export type BridgePhotoScope = {
  folder: ResolvedBridgePhotoFolder;
  count?: number;
  paths?: string[];
  sizes: Record<string, number>;
  whole: boolean;
  implicitWhole: boolean;
  filterLabel: string;
  needsLocalMarks: boolean;
};

export function isFolderLevelPhotoTask(task: BridgePhotoTask["task"]) {
  return task === "jpg-prep" || task === "customer-import" || isBridgeSceneTask(task);
}

export function photoScopeHeading(scope: BridgePhotoScope, task: string) {
  const count = scope.count === undefined ? "장수 확인 필요" : `${scope.count.toLocaleString("ko-KR")}장`;
  return `“${scope.folder.label.normalize("NFC")}” ${scope.filterLabel} ${count} ${task}`;
}

export function isFilteredBridgeTask(request: BridgePhotoTask) {
  return Boolean(request.filter.rating || request.filter.color || request.filter.source);
}

export async function prepareBridgePhotoScope(folder: ResolvedBridgePhotoFolder, request: BridgePhotoTask): Promise<BridgePhotoScope> {
  let { row } = folder;
  if (request.task === "jpg-prep" && folder.projectPath && folder.projectPath !== folder.nasPath && !folder.localPath) {
    folder = { ...folder, key: nasBridgeSelectionKey(folder.projectPath), nasPath: folder.projectPath, row: null };
    row = null;
  }
  const { filter } = request;
  const source = filter.source ?? row?.source ?? "adobe";
  const raw = request.task === "raw-match";
  const sceneTask = isBridgeSceneTask(request.task);
  const filtered = isFilteredBridgeTask(request) && request.task !== "jpg-prep" && !sceneTask;
  const folderLevel = isFolderLevelPhotoTask(request.task);
  // RAW matching needs file names, so an empty selection never turns into the whole folder.
  const auto = !raw && !filtered && !folderLevel && filter.mode === "auto" && !row?.selected_files.length;
  const whole = request.task === "jpg-prep" || !filtered && (folderLevel || auto || filter.mode === "all");
  let paths = whole ? undefined : row?.selected_files ?? [];
  const sizes = sceneTask || raw ? {} : { ...row?.selection_state.selectedSizes };
  const needsAdobe = filtered && source !== "olivia" && (Boolean(filter.rating || filter.color) || !row || row.source === "olivia");

  if (filtered && needsAdobe && folder.nasPath && !folder.localPath) {
    const signal = AbortSignal.timeout(73_000);
    const options = { fetcher: internalFetcher, timeoutMs: 65_000, signal };
    const result = await loadRemoteBridgeRatings(folder.nasPath, { ...options, jpgOnly: true });
    const entries = [...result.ratings];
    if (!result.jpgOnly) {
      const paths = (await listStandaloneNasJpgs(folder.nasPath, signal, bridgeNasFolderSource(folder.nasPath))).map((file) => file.path);
      entries.length = 0;
      for (let index = 0; index < paths.length; index += 1600) {
        const groups = [0, 400, 800, 1200].map((offset) => paths.slice(index + offset, index + offset + 400)).filter((group) => group.length);
        const ratings = await Promise.all(groups.map((photoPaths) => loadRemoteBridgeRatings(folder.nasPath!, { ...options, photoPaths })));
        for (const group of ratings) entries.push(...group.ratings);
      }
    }
    const ratings: Record<string, number> = {};
    const colors: BridgeColorLabels = {};
    const purple = new Set<string>();
    for (const entry of entries) {
      if (!entry.relativePath) continue;
      const key = normalizeBridgeSelectionPath(entry.relativePath);
      if (entry.rating) ratings[key] = entry.rating;
      if (entry.colorLabel) colors[key] = entry.colorLabel;
      if (entry.purpleLabel) purple.add(key);
    }
    paths = bridgeChatFilterPaths(filter, row, { ratings, colors, purple });
  } else if (filtered) {
    paths = bridgeChatFilterPaths(filter, row);
  }

  const needsLocalMarks = Boolean(needsAdobe && folder.localPath);
  const localLeaf = folder.localPath?.split("/").at(-1);
  const needsParentCount = request.task === "jpg-prep" && localLeaf
    && (/^jpg(?:\s*전체|원본)?$/iu.test(localLeaf) || isCameraGeneratedFolderName(localLeaf));
  let count: number | undefined = whole ? needsParentCount ? undefined : row?.selection_state.fileCount : needsLocalMarks ? undefined : paths?.length;
  const needExactSizes = ["rename", "resize", "gallery-send"].includes(request.task) && paths?.some((path) => !sizes[path]);
  if (!raw && folder.nasPath && !folder.localPath && (whole || needExactSizes) && (request.task !== "classification-review" || !row)) {
    const files = await listStandaloneNasJpgs(folder.nasPath, AbortSignal.timeout(70_000), bridgeNasFolderSource(folder.nasPath));
    const inventory = new Map(files.map(({ path, size }) => [normalizeBridgeSelectionPath(path), size]));
    if (paths && paths.some((path) => !inventory.has(path))) throw new Error("저장한 셀렉의 JPG가 현재 폴더에 없습니다. Bridge에서 폴더를 새로고침해 주세요.");
    if (whole) {
      count = inventory.size;
      // Pass exact paths to workers that can address specific photos.
      if (["rename", "resize", "tcut", "retouch", "gallery-send"].includes(request.task)) paths = [...inventory.keys()];
    }
    if (paths) for (const path of paths) sizes[path] = inventory.get(path)!;
  }
  const filterLabel = whole ? "폴더 전체" : bridgeChatTargetLabel(filter, source, filtered ? null : row?.selection_state.criteria.rating);
  const implicitWhole = auto || request.task === "jpg-prep" && (isFilteredBridgeTask(request) || filter.mode === "selection");
  return { folder, count, paths, sizes, whole, implicitWhole, needsLocalMarks, filterLabel };
}
