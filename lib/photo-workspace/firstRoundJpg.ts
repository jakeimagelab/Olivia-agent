import { normalizePhotoToolFileKey } from "@/lib/photo-bridge/toolLinkage";
import { isHiddenSystemFile } from "@/lib/photo/extensions";

export const FIRST_ROUND_JPG_ACTION = "PHOTO_FIRST_ROUND_JPG";
export const FIRST_ROUND_JPG_DIRECTORY = "1차보정본";
export const FIRST_ROUND_JPG_LIMIT = 10_000;

export type FirstRoundJpgPayload = {
  source_relative_path: string;
  reference_names: string[];
};

export type FirstRoundJpgIssue = {
  kind: "missing" | "duplicate" | "conflict" | "error";
  name: string;
  detail?: string;
};

export type FirstRoundJpgResult = {
  ok: true;
  count: number;
  moved: number;
  issues: FirstRoundJpgIssue[];
};

export type FirstRoundJpgProgress = (current: number, total: number, message: string) => void | Promise<void>;

export function isFirstRoundJpgName(name: string) {
  return !isHiddenSystemFile(name) && /\.jpe?g$/iu.test(name);
}

function indexByFilename<T>(items: Iterable<T>, readName: (item: T) => string) {
  const index = new Map<string, T[]>();
  for (const item of items) {
    const name = readName(item);
    if (!isFirstRoundJpgName(name)) continue;
    const key = normalizePhotoToolFileKey(name);
    const found = index.get(key);
    if (found) found.push(item);
    else index.set(key, [item]);
  }
  return index;
}

export function matchFirstRoundJpgs<T extends { name: string; path: string }>(
  referenceNames: readonly string[], sources: readonly T[], destinationNames: readonly string[],
) {
  const referenceIndex = indexByFilename(referenceNames, (name) => name);
  const sourceIndex = indexByFilename(sources, (source) => source.name);
  const destinationIndex = indexByFilename(destinationNames, (name) => name);
  const matches: T[] = [];
  const result: FirstRoundJpgResult = { ok: true, count: referenceIndex.size, moved: 0, issues: [] };
  for (const [key, names] of referenceIndex) {
    const name = names[0];
    const candidates = sourceIndex.get(key) ?? [];
    const destination = destinationIndex.get(key);
    if (names.length > 1) {
      result.issues.push({ name, kind: "duplicate", detail: "끌어 놓은 폴더에 같은 이름이 여러 개 있습니다." });
    } else if (candidates.length > 1) {
      result.issues.push({ name, kind: "duplicate", detail: candidates.map(({ path }) => path).join(" · ") });
    } else if (destination) {
      result.issues.push({ name, kind: "conflict", detail: "1차보정본에 같은 이름이 있습니다." });
    } else if (candidates.length === 0) {
      result.issues.push({ name, kind: "missing" });
    } else {
      matches.push(candidates[0]);
    }
  }
  return { matches, result };
}
