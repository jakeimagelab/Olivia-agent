import { bridgeLocalPhotoId, type BridgeFolderScan, type BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import {
  normalizeBridgeColorLabels,
  normalizeBridgeRatingEdits,
  type BridgeColorLabel,
  type BridgeColorLabels,
  type BridgeRatingEdit,
  type BridgeRatingEdits,
} from "@/lib/photo-bridge/labels";
import type { RemoteBridgeThumbnail } from "@/lib/photo-bridge/remoteThumbnails";
import {
  DEFAULT_BRIDGE_SELECTION_SOURCE,
  normalizeBridgeSelectionSource,
  type BridgeSelectionSource,
} from "@/lib/photo-bridge/toolLinkage";

type StorageReader = Pick<Storage, "getItem">;
type MarksStorage = Pick<Storage, "getItem" | "setItem">;

export type BridgeFolderMarks = {
  ratings: Record<string, number>;
  ratingEdits: BridgeRatingEdits;
  colorLabels: BridgeColorLabels;
  excludedIds: Set<string>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeBridgeRatings(value: unknown) {
  if (!isRecord(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([id, rating]) => (
    Number.isInteger(rating) && Number(rating) >= 1 && Number(rating) <= 5
      ? [[id, Number(rating)] as const]
      : []
  )));
}

export function readBridgeFolderSelectionSource(
  storage: StorageReader,
  folderKey: string,
  fallback = DEFAULT_BRIDGE_SELECTION_SOURCE,
): BridgeSelectionSource {
  try {
    const saved = storage.getItem(`olivia-bridge-selection-source:${folderKey}`);
    return saved === null ? fallback : normalizeBridgeSelectionSource(saved);
  } catch {
    return fallback;
  }
}

export function readBridgeFolderMarks(
  storage: StorageReader,
  folderPath: string,
): BridgeFolderMarks & { savedPhotoIds: Set<string> } {
  try {
    const key = `olivia-bridge:marks:${folderPath}`;
    const value = storage.getItem(key.normalize("NFC")) ?? storage.getItem(key) ?? storage.getItem(key.normalize("NFD"));
    const parsed: unknown = JSON.parse(value ?? "{}");
    if (!isRecord(parsed)) throw new Error("invalid_bridge_marks");
    return {
      ratings: normalizeBridgeRatings(parsed.ratings),
      ratingEdits: normalizeBridgeRatingEdits(parsed.ratingEdits),
      colorLabels: normalizeBridgeColorLabels(parsed.colorLabels),
      excludedIds: new Set(Array.isArray(parsed.excluded)
        ? parsed.excluded.filter((id): id is string => typeof id === "string")
        : []),
      savedPhotoIds: new Set(Array.isArray(parsed.savedPhotoIds)
        ? parsed.savedPhotoIds.filter((id): id is string => typeof id === "string")
        : []),
    };
  } catch {
    return {
      ratings: {},
      ratingEdits: {},
      colorLabels: {},
      excludedIds: new Set(),
      savedPhotoIds: new Set(),
    };
  }
}

type LocalBridgeMarkScan = Pick<BridgeFolderScan, "jpgs" | "classificationScope">;
type BridgeFolderMarkValues = {
  ratings: Readonly<Record<string, number>>;
  ratingEdits: Readonly<BridgeRatingEdits>;
  colorLabels: Readonly<BridgeColorLabels>;
  excludedIds: ReadonlySet<string>;
};

type LocalBridgePhotoMarks = {
  rating?: number;
  ratingEdit?: BridgeRatingEdit;
  color?: BridgeColorLabel;
  excluded: boolean;
};

function photoMarks(marks: BridgeFolderMarkValues, id: string): LocalBridgePhotoMarks {
  return { rating: marks.ratings[id], ratingEdit: marks.ratingEdits[id], color: marks.colorLabels[id], excluded: marks.excludedIds.has(id) };
}

function hasPhotoMarks(marks: LocalBridgePhotoMarks) {
  return marks.rating !== undefined || marks.ratingEdit !== undefined || marks.color !== undefined || marks.excluded;
}

function setPhotoMarks(marks: BridgeFolderMarks, id: string, value: LocalBridgePhotoMarks) {
  if (value.rating === undefined) delete marks.ratings[id];
  else marks.ratings[id] = value.rating;
  if (value.ratingEdit === undefined) delete marks.ratingEdits[id];
  else marks.ratingEdits[id] = value.ratingEdit;
  if (value.color === undefined) delete marks.colorLabels[id];
  else marks.colorLabels[id] = value.color;
  if (value.excluded) marks.excludedIds.add(id);
  else marks.excludedIds.delete(id);
}

function localBridgeMarkLookup(storage: StorageReader, folderPath: string, scan: LocalBridgeMarkScan) {
  const parts = folderPath.normalize("NFC").split(" / ");
  // A camera-folder scan can list sibling cameras using paths relative to JPG전체.
  const base = scan.classificationScope && parts.at(-1) !== scan.classificationScope.outputDirectory.name.normalize("NFC")
    ? parts.slice(0, -1) : parts;
  const cache = new Map<string, ReturnType<typeof readBridgeFolderMarks>>();
  function read(path: string) {
    const key = path.normalize("NFC");
    const cached = cache.get(key);
    if (cached) return cached;
    const marks = readBridgeFolderMarks(storage, path);
    cache.set(key, marks);
    return marks;
  }

  return (photo: BridgeJpgFile) => {
    const directories = [...base, ...photo.relativeDirectory.split("/").filter(Boolean)];
    const path = directories.join(" / ");
    const name = photo.sourceName ?? photo.name;
    const id = bridgeLocalPhotoId(path, name, photo.size, photo.lastModified);
    const owner = read(path);
    let value = photoMarks(owner, id);
    if (!owner.savedPhotoIds.has(id) && !hasPhotoMarks(value)) {
      // Older versions stored marks with the ID of whichever folder view was open.
      value = photoMarks(read(folderPath), photo.id);
      for (let depth = directories.length - 1; depth > 0 && !hasPhotoMarks(value); depth -= 1) {
        const parent = directories.slice(0, depth).join(" / ");
        const relativePath = [...directories.slice(depth), name].join("/");
        value = photoMarks(read(parent), bridgeLocalPhotoId(parent, relativePath, photo.size, photo.lastModified));
      }
    }
    return { path, id, owner, value };
  };
}

export function readBridgeLocalFolderMarks(storage: StorageReader, folderPath: string, scan: LocalBridgeMarkScan): BridgeFolderMarks {
  const lookup = localBridgeMarkLookup(storage, folderPath, scan);
  const result: BridgeFolderMarks = { ratings: {}, ratingEdits: {}, colorLabels: {}, excludedIds: new Set() };
  for (const photo of scan.jpgs) setPhotoMarks(result, photo.id, lookup(photo).value);
  return result;
}

export function saveBridgeLocalFolderMarks(storage: MarksStorage, folderPath: string, scan: LocalBridgeMarkScan, current: BridgeFolderMarkValues) {
  const lookup = localBridgeMarkLookup(storage, folderPath, scan);
  const changed = new Map<string, ReturnType<typeof readBridgeFolderMarks>>();
  for (const photo of scan.jpgs) {
    const { path, id, owner, value } = lookup(photo);
    const next = photoMarks(current, photo.id);
    if (value.rating === next.rating && value.ratingEdit === next.ratingEdit
      && value.color === next.color && value.excluded === next.excluded) continue;
    setPhotoMarks(owner, id, next);
    // A cleared mark must take precedence over a legacy mark saved in an ancestor view.
    owner.savedPhotoIds.add(id);
    changed.set(path, owner);
  }
  for (const [path, marks] of changed) {
    storage.setItem(`olivia-bridge:marks:${path}`, JSON.stringify({
      ratings: marks.ratings,
      ratingEdits: marks.ratingEdits,
      colorLabels: marks.colorLabels,
      excluded: [...marks.excludedIds],
      savedPhotoIds: [...marks.savedPhotoIds],
    }));
  }
}

export function bridgeFolderMarksByName(
  jpgs: readonly (Pick<BridgeJpgFile, "id" | "name"> & Partial<Pick<BridgeJpgFile, "relativePath">>)[],
  ratings: Readonly<Record<string, number>>,
  colorLabels: Readonly<BridgeColorLabels>,
) {
  return {
    ratings: Object.fromEntries(jpgs.flatMap((photo) => {
      const rating = ratings[photo.id];
      return rating ? [[photo.relativePath || photo.name, rating] as const] : [];
    })),
    colorLabels: Object.fromEntries(jpgs.map((photo) => [photo.relativePath || photo.name, colorLabels[photo.id] ?? 0])),
  };
}

export function remoteBridgeThumbnailsToJpgs(
  folderPath: string,
  thumbs: readonly RemoteBridgeThumbnail[],
): BridgeJpgFile[] {
  return thumbs.map((thumb) => ({
    id: `${folderPath}:${thumb.relativePath}:${thumb.size}:${thumb.lastModified}`,
    name: thumb.name.normalize("NFC"),
    relativeDirectory: thumb.relativePath.includes("/")
      ? thumb.relativePath.split("/").slice(0, -1).join("/").normalize("NFC")
      : "",
    relativePath: thumb.relativePath.normalize("NFC"),
    extension: thumb.name.split(".").pop()?.toLocaleUpperCase("en-US") ?? "JPG",
    thumbnailUrl: thumb.dataUrl,
    size: thumb.size,
    lastModified: thumb.lastModified,
    captureTimestamp: thumb.captureTimestamp,
    timestampSource: thumb.timestampSource,
  }));
}
