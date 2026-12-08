import type { BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import {
  matchesBridgeLabelFilters,
  type BridgeColorLabels,
  type BridgeLabelFilters,
  type BridgeRatingEdits,
} from "@/lib/photo-bridge/labels";
import type { BridgeSelectionSource } from "@/lib/photo-bridge/toolLinkage";
import { normalizeRemoteNasRelativePath } from "@/lib/remote-nas/path";

export type BridgeSelectionCriteria = BridgeLabelFilters & { view: "all" | "starred" | "colored" };
export type BridgeSelectionState = {
  manual: string[];
  removed: string[];
  oliviaRatings: Record<string, number>;
  ratingEdits: BridgeRatingEdits;
  oliviaColors: BridgeColorLabels;
  adobeRatings: Record<string, number>;
  adobeColors: BridgeColorLabels;
  criteria: BridgeSelectionCriteria;
  fileCount?: number;
  selectedSizes?: Record<string, number>;
};
export type BridgeSelectionFolder = {
  folder_key: string;
  nas_path: string | null;
  local_label: string;
  client_id: string | null;
  workflow_run_id: string | null;
};
export type BridgeSelectionSnapshot = BridgeSelectionFolder & {
  source: BridgeSelectionSource;
  selected_files: string[];
  ratings: Record<string, number>;
  color_labels: BridgeColorLabels;
  excluded: string[];
  selection_state: BridgeSelectionState;
  updated_at: string;
};
export type BridgeSelectionRow = BridgeSelectionSnapshot & { id: string };

export type OliviaBridgeSelectionContext = {
  folderKey: string;
  localPath?: string;
  localFolderKey?: string;
  nasPath?: string;
  selectionId?: string;
  source: BridgeSelectionSource;
  selectedCount: number;
  syncPending?: boolean;
};

export function normalizeBridgeSelectionPath(value: string): string {
  const path = normalizeRemoteNasRelativePath(value);
  if (!path || /[\u0000-\u001f]/u.test(path)) throw new Error("올바른 Bridge 상대 경로가 아닙니다.");
  return path.normalize("NFC");
}

export function nasBridgeSelectionKey(path: string): string {
  return `nas:${normalizeBridgeSelectionPath(path)}`;
}

export function localBridgeSelectionKey(identity: string, segments: readonly string[]): string {
  return `local:${identity}/${normalizeBridgeSelectionPath(segments.join("/"))}`;
}

export function normalizeBridgeSelectionKey(value: string): string {
  if (value.startsWith("nas:")) return nasBridgeSelectionKey(value.slice(4));
  const match = /^local:([0-9a-f-]{36})\/(.+)$/iu.exec(value);
  if (match) return localBridgeSelectionKey(match[1].toLowerCase(), [match[2]]);
  throw new Error("올바른 Bridge 폴더 키가 아닙니다.");
}

export function bridgeSelectionPath(photo: Pick<BridgeJpgFile, "relativePath" | "name">): string {
  return normalizeBridgeSelectionPath(photo.relativePath || photo.name);
}

export function bridgeSelectionPaths(jpgs: readonly BridgeJpgFile[]) {
  return jpgs.flatMap((photo) => {
    try {
      return [{ id: photo.id, path: bridgeSelectionPath(photo) }];
    } catch {
      return [];
    }
  });
}

export function projectBridgeSelectionSnapshot({
  folder, paths, source, manual, removed, excluded, ratings, colors, ratingEdits,
  oliviaRatings, oliviaColors, adobeRatings, adobeColors, criteria, sizes,
}: {
  folder: BridgeSelectionFolder;
  paths: ReturnType<typeof bridgeSelectionPaths>;
  source: BridgeSelectionSource;
  manual: ReadonlySet<string>;
  removed: ReadonlySet<string>;
  excluded: ReadonlySet<string>;
  ratings: Readonly<Record<string, number>>;
  colors: Readonly<BridgeColorLabels>;
  ratingEdits: Readonly<BridgeRatingEdits>;
  oliviaRatings: Readonly<Record<string, number>>;
  oliviaColors: Readonly<BridgeColorLabels>;
  adobeRatings: Readonly<Record<string, number>>;
  adobeColors: Readonly<BridgeColorLabels>;
  criteria: BridgeSelectionCriteria;
  sizes?: Readonly<Record<string, number>>;
}): Omit<BridgeSelectionSnapshot, "updated_at"> {
  const ordered = [...paths].sort((left, right) => left.path.localeCompare(right.path));
  const projectSet = (ids: ReadonlySet<string>) => ordered.filter(({ id }) => ids.has(id)).map(({ path }) => path);
  const projectRecord = <T,>(values: Readonly<Record<string, T>>) => Object.fromEntries(
    ordered.flatMap(({ id, path }) => Object.hasOwn(values, id) ? [[path, values[id]] as const] : []),
  );
  const selected = ordered.filter(({ id }) => {
    if (excluded.has(id) || removed.has(id)) return false;
    if (!matchesBridgeLabelFilters(id, criteria, ratings, colors)) return false;
    if (criteria.view === "starred") return Boolean(ratings[id]);
    if (criteria.view === "colored") return Boolean(colors[id]);
    return (source !== "adobe" && manual.has(id)) || Boolean(ratings[id] || colors[id]);
  });

  return {
    ...folder,
    source,
    selected_files: selected.map(({ path }) => path),
    ratings: projectRecord(ratings),
    color_labels: projectRecord(colors),
    excluded: projectSet(excluded),
    selection_state: {
      manual: projectSet(manual),
      removed: projectSet(removed),
      oliviaRatings: projectRecord(oliviaRatings),
      ratingEdits: projectRecord(ratingEdits),
      oliviaColors: projectRecord(oliviaColors),
      adobeRatings: projectRecord(adobeRatings),
      adobeColors: projectRecord(adobeColors),
      criteria,
      fileCount: ordered.length,
      selectedSizes: sizes ? Object.fromEntries(ordered.flatMap(({ id, path }) => (
        sizes[id] > 0 && (manual.has(id) || ratings[id] || colors[id] || oliviaRatings[id] || adobeRatings[id] || oliviaColors[id] || adobeColors[id])
          ? [[path, sizes[id]]] : []
      ))) : {},
    },
  };
}

export function restoreBridgeSelectionSnapshot(snapshot: BridgeSelectionSnapshot, paths: ReturnType<typeof bridgeSelectionPaths>) {
  const restoreSet = (values: readonly string[]) => {
    const set = new Set(values);
    return new Set(paths.filter(({ path }) => set.has(path)).map(({ id }) => id));
  };
  const restoreRecord = <T,>(values: Readonly<Record<string, T>>) => Object.fromEntries(
    paths.flatMap(({ id, path }) => Object.hasOwn(values, path) ? [[id, values[path]] as const] : []),
  );
  const state = snapshot.selection_state;
  return {
    ratings: restoreRecord(state.oliviaRatings),
    ratingEdits: restoreRecord(state.ratingEdits),
    colors: restoreRecord(state.oliviaColors),
    adobeRatings: restoreRecord(state.adobeRatings),
    adobeColors: restoreRecord(state.adobeColors),
    effectiveRatings: restoreRecord(snapshot.ratings),
    manual: restoreSet(state.manual),
    removed: restoreSet(state.removed),
    excluded: restoreSet(snapshot.excluded),
    criteria: state.criteria,
  };
}

// A folder view with subfolders turned off can only edit entries it currently knows.
export function mergeBridgeSelectionScope(
  previous: BridgeSelectionSnapshot | null,
  next: Omit<BridgeSelectionSnapshot, "updated_at">,
  paths: ReturnType<typeof bridgeSelectionPaths>,
): Omit<BridgeSelectionSnapshot, "updated_at"> {
  if (!previous) return next;
  const known = new Set(paths.map(({ path }) => path));
  const keepPaths = (old: readonly string[], current: readonly string[]) => [...old.filter((path) => !known.has(path)), ...current].sort();
  const keepValues = <T,>(old: Record<string, T>, current: Record<string, T>) => ({
    ...Object.fromEntries(Object.entries(old).filter(([path]) => !known.has(path))),
    ...current,
  });
  const state = previous.selection_state;
  const update = next.selection_state;
  return {
    ...next,
    // The work list belongs to the current view. Retain marks outside it for a later expanded view.
    excluded: keepPaths(previous.excluded, next.excluded),
    selection_state: {
      manual: keepPaths(state.manual, update.manual),
      removed: keepPaths(state.removed, update.removed),
      oliviaRatings: keepValues(state.oliviaRatings, update.oliviaRatings),
      ratingEdits: keepValues(state.ratingEdits, update.ratingEdits),
      oliviaColors: keepValues(state.oliviaColors, update.oliviaColors),
      adobeRatings: keepValues(state.adobeRatings, update.adobeRatings),
      adobeColors: keepValues(state.adobeColors, update.adobeColors),
      criteria: update.criteria,
      fileCount: update.fileCount,
      selectedSizes: update.selectedSizes,
    },
  };
}
