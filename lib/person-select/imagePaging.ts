import { isInsideDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";
import { displayGalleryRelativePath, galleryFolderPath } from "@/lib/select-gallery/customerBridge";

export const PERSON_SELECT_IMAGE_PAGE_SIZE = 72;
export const PERSON_SELECT_IMAGE_PAGE_MAX = 120;

export type PersonSelectImageMetadataRow = {
  id: string;
  original_file_name: string;
  source_rel_path: string;
  thumb_path?: string | null;
  preview_path?: string | null;
  width?: number | null;
  height?: number | null;
  sort_order: number | null;
};

export type PersonSelectFolderManifestEntry = {
  path: string;
  name: string;
  parentPath: string;
  depth: number;
  directCount: number;
  totalCount: number;
  representativeImageId: string | null;
};

export type PersonSelectFolderManifest = {
  totalCount: number;
  rootPhotoCount: number;
  folders: PersonSelectFolderManifestEntry[];
};

export type PersonSelectImagePageQuery = {
  location: "all" | "folder";
  folderPath?: string;
  search?: string;
  cursor?: string | null;
  limit?: number;
};

type PersonSelectImageCursor = { sortOrder: number; id: string };
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizedSortOrder(value: number | null | undefined) {
  return Number.isFinite(value) ? Number(value) : Number.MAX_SAFE_INTEGER;
}

function compareImageOrder(
  left: Pick<PersonSelectImageMetadataRow, "sort_order" | "id">,
  right: Pick<PersonSelectImageMetadataRow, "sort_order" | "id">,
) {
  const sortDifference = normalizedSortOrder(left.sort_order) - normalizedSortOrder(right.sort_order);
  return sortDifference || left.id.localeCompare(right.id);
}

export function encodePersonSelectImageCursor(row: Pick<PersonSelectImageMetadataRow, "sort_order" | "id">) {
  return Buffer.from(JSON.stringify({
    sortOrder: normalizedSortOrder(row.sort_order),
    id: row.id,
  }), "utf8").toString("base64url");
}

export function decodePersonSelectImageCursor(value: string | null | undefined): PersonSelectImageCursor | null {
  if (!value || value.length > 512) return null;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<PersonSelectImageCursor>;
    if (!Number.isFinite(parsed.sortOrder) || typeof parsed.id !== "string" || !UUID_PATTERN.test(parsed.id)) return null;
    return { sortOrder: Number(parsed.sortOrder), id: parsed.id };
  } catch {
    return null;
  }
}

export function personSelectImageSearchTokens(value: string | null | undefined) {
  return [...new Set((value ?? "")
    .normalize("NFC")
    .split(/[\s,]+/)
    .map((token) => token.trim().toLocaleLowerCase("ko-KR"))
    .filter(Boolean)
    .slice(0, 10)
    .map((token) => token.slice(0, 80)))];
}

export function buildPersonSelectFolderManifest(
  rows: readonly Pick<PersonSelectImageMetadataRow, "id" | "source_rel_path" | "sort_order">[],
  additionalFolders: readonly string[] = [],
): PersonSelectFolderManifest {
  const folders = new Map<string, PersonSelectFolderManifestEntry>();
  const children = new Map<string, PersonSelectFolderManifestEntry[]>();
  let totalCount = 0;
  let rootPhotoCount = 0;

  function addFolder(path: string, imageId: string | null) {
    let parentPath = "";
    const parts = path.split("/").filter(Boolean);
    parts.forEach((name, depth) => {
      const current = parentPath ? `${parentPath}/${name}` : name;
      let folder = folders.get(current);
      if (!folder) {
        folder = { path: current, name, parentPath, depth, directCount: 0, totalCount: 0, representativeImageId: imageId };
        folders.set(current, folder);
        const siblings = children.get(parentPath) ?? [];
        siblings.push(folder);
        children.set(parentPath, siblings);
      }
      if (imageId !== null) {
        folder.totalCount += 1;
        if (depth === parts.length - 1) folder.directCount += 1;
      }
      parentPath = current;
    });
  }

  for (const row of [...rows].sort(compareImageOrder)) {
    const relativePath = displayGalleryRelativePath(row.source_rel_path);
    if (!relativePath || isInsideDeliveredRoundFolder(relativePath)) continue;
    totalCount += 1;
    const path = galleryFolderPath(relativePath);
    if (path) addFolder(path, row.id);
    else rootPhotoCount += 1;
  }
  for (const path of additionalFolders) {
    if (!isInsideDeliveredRoundFolder(path)) addFolder(displayGalleryRelativePath(path), null);
  }
  // A later upload may add a child after a different branch. Keep each subtree contiguous.
  const ordered: PersonSelectFolderManifestEntry[] = [];
  function visit(parent: string) {
    for (const folder of children.get(parent) ?? []) {
      ordered.push(folder);
      visit(folder.path);
    }
  }
  visit("");
  return { totalCount, rootPhotoCount, folders: ordered };
}

export function personSelectImageMatchesQuery(
  row: Pick<PersonSelectImageMetadataRow, "original_file_name" | "source_rel_path">,
  query: Pick<PersonSelectImagePageQuery, "location" | "folderPath" | "search">,
) {
  const relativePath = displayGalleryRelativePath(row.source_rel_path);
  if (!relativePath || isInsideDeliveredRoundFolder(relativePath)) return false;
  if (query.location === "folder") {
    const requestedFolder = displayGalleryRelativePath(query.folderPath);
    if (galleryFolderPath(relativePath) !== requestedFolder) return false;
  }
  const tokens = personSelectImageSearchTokens(query.search);
  if (!tokens.length) return true;
  const fileName = row.original_file_name.normalize("NFC").toLocaleLowerCase("ko-KR");
  return tokens.some((token) => fileName.includes(token));
}

export function paginatePersonSelectImageRows<T extends PersonSelectImageMetadataRow>(
  rows: readonly T[],
  query: PersonSelectImagePageQuery,
) {
  const limit = Math.min(PERSON_SELECT_IMAGE_PAGE_MAX, Math.max(1, Math.trunc(query.limit ?? PERSON_SELECT_IMAGE_PAGE_SIZE)));
  const cursor = query.cursor ? decodePersonSelectImageCursor(query.cursor) : null;
  if (query.cursor && !cursor) throw new Error("사진 페이지 위치가 올바르지 않습니다.");
  const matching = rows
    .filter((row) => personSelectImageMatchesQuery(row, query))
    .sort(compareImageOrder);
  const remaining = cursor
    ? matching.filter((row) => compareImageOrder(row, { sort_order: cursor.sortOrder, id: cursor.id }) > 0)
    : matching;
  const items = remaining.slice(0, limit);
  return {
    items,
    nextCursor: remaining.length > limit && items.length
      ? encodePersonSelectImageCursor(items[items.length - 1])
      : null,
    totalCount: matching.length,
  };
}
