import { RAW_PHOTO_EXTENSIONS, SELECTABLE_IMAGE_EXTENSIONS } from "@/lib/photo/extensions";
import { readJpgCaptureTime } from "@/lib/selectMatch/captureTimeReader";
import type { BridgeRawCopyIssue, BridgeRawSearchFile, BridgeRawSearchPayload } from "@/lib/selectMatch/bridgeRawCopyTypes";
import { normalizeRawBasename } from "@/lib/selectMatch/rawIndexRules";
import { resolveBridgeLocalJpgs } from "./standaloneLocalFiles";

type RawSearchDirectory = BridgeRawSearchPayload["rawSearch"] & Pick<BridgeRawSearchPayload, "sourceKind">;

function photoStem(filename: string) {
  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return filename;
  const extension = filename.slice(dot + 1).toLowerCase();
  return RAW_PHOTO_EXTENSIONS.has(extension) || SELECTABLE_IMAGE_EXTENSIONS.has(extension)
    ? filename.slice(0, dot) : filename;
}

export function parseStandaloneRawNames(text: string) {
  const names = new Map<string, string>();
  for (const token of text.normalize("NFC").match(/"[^"\r\n]+"|[^\s,"]+/gu) ?? []) {
    const filename = token.replace(/^"|"$/gu, "").trim();
    const stem = normalizeRawBasename(photoStem(filename));
    if (stem && !names.has(stem)) names.set(stem, filename);
  }
  return names;
}

export function standaloneRawMatchFiles(
  selectedPaths: readonly string[],
  names?: ReadonlyMap<string, string>,
): BridgeRawSearchFile[] {
  const selected = [...new Set(selectedPaths)].map((relativePath) => ({
    name: photoStem(relativePath.split("/").at(-1) ?? ""), relativePath,
  })).filter(({ name }) => Boolean(name));
  if (!names) return selected;

  const referencePaths = new Map<string, string | undefined>();
  for (const { name, relativePath } of selected) {
    const stem = normalizeRawBasename(name);
    referencePaths.set(stem, referencePaths.has(stem) ? undefined : relativePath);
  }
  return [...names].map(([stem, filename]) => {
    const relativePath = referencePaths.get(stem);
    return { name: photoStem(filename), ...(relativePath ? { relativePath } : {}) };
  });
}

export function prepareStandaloneRawCopy(
  directory: RawSearchDirectory, files: BridgeRawSearchFile[], knownNasJpgFolder?: string,
): BridgeRawSearchPayload {
  const { sourceKind, ...rawSearch } = directory;
  return { sourceKind, rawSearch, files, ...(sourceKind === "nas" && knownNasJpgFolder ? { jpgFolder: knownNasJpgFolder } : {}) };
}

export function shootFolder(jpgDirectory?: string) {
  const parts = jpgDirectory?.split("/").filter(Boolean) ?? [];
  const shoot = parts.findLastIndex((segment) => /^\d{4,8}(?:[_ -]|$)/u.test(segment));
  if (shoot >= 0) return parts.slice(0, shoot + 1).join("/");
  const jpg = parts.findLastIndex((segment) => /^jpg(?:\s*전체|원본)?$/iu.test(segment));
  return (jpg > 0 ? parts.slice(0, jpg) : parts).join("/");
}

export async function readStandaloneJpgCaptureTime(root: FileSystemDirectoryHandle, relativePath: string) {
  const [reference] = await resolveBridgeLocalJpgs(root, [relativePath]).catch(() => []);
  const time = await reference?.handle.getFile().then(readJpgCaptureTime).catch(() => null);
  return time?.timestampMs;
}

export async function addDuplicateJpgTimes(
  payload: BridgeRawSearchPayload, issues: BridgeRawCopyIssue[], root: FileSystemDirectoryHandle, signal: AbortSignal,
) {
  const duplicates = new Set(issues.filter(({ kind }) => kind === "duplicate").map(({ relativePath }) => relativePath));
  const files = [...payload.files];
  let found = false;
  for (const [index, file] of files.entries()) {
    signal.throwIfAborted();
    if (!file.relativePath || file.captureTimeMs !== undefined || !duplicates.has(file.relativePath)) continue;
    const captureTimeMs = await readStandaloneJpgCaptureTime(root, file.relativePath);
    if (captureTimeMs === undefined) continue;
    files[index] = { ...file, captureTimeMs };
    found = true;
  }
  return found ? { ...payload, files } : payload;
}
