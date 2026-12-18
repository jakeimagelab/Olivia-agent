import { isDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";
import {
  classifyPersonFolderName,
  normalizeNfc,
  parseGroupFolderName,
  parsePersonFolderName,
} from "./folderRules";

export type PersonSelectImportLayout = "school" | "person-folders" | "project";

export type LocalPersonSelectSource = {
  file: File;
  relativePath: string;
};

export type LocalPersonSelectCandidate = LocalPersonSelectSource & {
  fileName: string;
  category: string;
  ownerName: string | null;
  ownerGroup: string | null;
};

export type LocalPersonSelectScan = {
  files: LocalPersonSelectCandidate[];
  skippedFolders: string[];
  groupFolders: string[];
  unnamedFolders: string[];
  emptyFolders: string[];
  folderCount?: number;
  additionalFolders?: string[];
};

const JPG_FILE = /\.jpe?g$/i;
const SCHOOL_MAPPINGS = {
  "선생님프로필": { category: "profile", owner: "person" },
  "담임선생님": { category: "homeroom", owner: "group" },
} as const;

export function isPersonSelectJpegFile(name: string) {
  return JPG_FILE.test(name);
}

export function isPersonSelectSchoolMappingFolder(name: string) {
  return Object.hasOwn(SCHOOL_MAPPINGS, name);
}

function pathSegments(value: string) {
  const normalized = normalizeNfc(value.replace(/\\/g, "/"));
  if (!normalized || /^(?:[A-Za-z]:)?\//.test(normalized) || normalized.includes("\0")) return null;
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === ".." || segment.startsWith(".") || isDeliveredRoundFolder(segment))) return null;
  return segments;
}

function folderOwner(layout: PersonSelectImportLayout, parts: string[]) {
  if (layout === "project") return { category: "photo", ownerName: null, ownerGroup: null };
  if (!parts.length) return null;
  if (layout === "person-folders") {
    const person = classifyPersonFolderName(parts[0]);
    return person.kind === "person" ? { category: "photo", ownerName: person.name, ownerGroup: null } : null;
  }
  if (parts.length < 2 || !isPersonSelectSchoolMappingFolder(parts[0])) return null;
  const mapping = SCHOOL_MAPPINGS[parts[0] as keyof typeof SCHOOL_MAPPINGS];
  const ownerName = mapping.owner === "person" ? parsePersonFolderName(parts[1], parts[0]) : null;
  const ownerGroup = mapping.owner === "group" ? parseGroupFolderName(parts[1], parts[0]) : null;
  return ownerName || ownerGroup ? { category: mapping.category, ownerName, ownerGroup } : null;
}

export function originalFolderOwner(layout: PersonSelectImportLayout, folder: string) {
  const parts = pathSegments(folder);
  return parts ? folderOwner(layout, parts) : null;
}

export function isOriginalFolder(layout: PersonSelectImportLayout, folder: string) {
  return (layout === "school" && isPersonSelectSchoolMappingFolder(folder)) || Boolean(originalFolderOwner(layout, folder));
}

/** Directories without a JPG descendant need separate storage, including empty leaves. */
export function originalFolderSummary(paths: Iterable<string>, directories: Iterable<string>) {
  const withPhotos = new Set<string>();
  const all = new Set<string>();
  function addParents(target: Set<string>, path: string) {
    while (path && !target.has(path)) {
      target.add(path);
      const slash = path.lastIndexOf("/");
      if (slash < 0) break;
      path = path.slice(0, slash);
    }
  }
  for (const path of paths) addParents(withPhotos, path.substring(0, path.lastIndexOf("/")));
  for (const folder of directories) addParents(all, folder);
  const additionalFolders = [...all].filter((path) => !withPhotos.has(path));
  return { folderCount: withPhotos.size + additionalFolders.length, additionalFolders };
}

export function deriveLocalImportRecord(layout: PersonSelectImportLayout, relativePath: string) {
  const segments = pathSegments(relativePath);
  if (!segments || !isPersonSelectJpegFile(segments.at(-1) ?? "")) return null;
  const owner = folderOwner(layout, segments.slice(0, -1));
  return owner ? { relativePath: segments.join("/"), fileName: segments.at(-1)!, ...owner } : null;
}

export function scanLocalPersonSelectFiles(
  sources: LocalPersonSelectSource[],
  layout: PersonSelectImportLayout,
  topLevelFolders: string[] = [],
  directories: string[] = [],
): LocalPersonSelectScan {
  const normalizedTop = [...new Set(topLevelFolders.map((name) => normalizeNfc(name)).filter(Boolean))];
  const groupFolders: string[] = [];
  const unnamedFolders: string[] = [];
  const skippedFolders: string[] = [];
  const personFolders: string[] = [];

  for (const folder of normalizedTop) {
    if (layout === "project") continue;
    if (layout === "school") {
      if (!isPersonSelectSchoolMappingFolder(folder) && !folder.startsWith(".")) skippedFolders.push(folder);
      continue;
    }
    const kind = classifyPersonFolderName(folder);
    if (kind.kind === "group") groupFolders.push(folder);
    else if (kind.kind === "unnamed") unnamedFolders.push(folder);
    else if (kind.kind === "person") personFolders.push(kind.name);
  }

  const files: LocalPersonSelectCandidate[] = sources.flatMap((source) => {
    const record = deriveLocalImportRecord(layout, source.relativePath);
    return record ? [{ ...source, ...record }] : [];
  });

  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath, "ko"));
  const ownersWithPhotos = new Set(files.map((file) => file.ownerName).filter((name): name is string => Boolean(name)));
  const emptyFolders = layout === "person-folders" ? personFolders.filter((name) => !ownersWithPhotos.has(name)) : [];
  const summary = originalFolderSummary(files.map((file) => file.relativePath), directories);
  return { files, skippedFolders, groupFolders, unnamedFolders, emptyFolders, ...summary };
}
