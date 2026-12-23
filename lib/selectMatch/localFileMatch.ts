import { resolveDroppedRawSearchFolder } from "@/lib/photo-bridge/browserRawSearchFolder";
import { runRemoteRawMatchCopy } from "./remoteRawMatch";
import { CAMERA_JPG_EXTENSIONS, RAW_PHOTO_EXTENSIONS } from "@/lib/photo/extensions";
import { DEFAULT_RAW_MATCH_CRITERIA } from "@/lib/photo-bridge/rawMatchDelivery";
import { readBridgeMarkFromJpegHeader, readRatingFromXmpText } from "@/lib/selectMatch/bridgeMarkReader";
import { normalizeRawBasename } from "@/lib/selectMatch/rawIndexRules";
import { isRawSearchSourceName } from "@/lib/selectMatch/rawSearchFolderLookup";
import type { RawIndex, RawIndexEntry } from "@/lib/selectMatch/rawIndexTypes";

export const LOCAL_FILE_MATCH_OUTPUT_NAME = "Selected_RAW";
export const LOCAL_FILE_MATCH_MIN_RATING = DEFAULT_RAW_MATCH_CRITERIA.minRating;
export type LocalFileMatchSelectionMode = "auto" | "rated" | "folder";

type PermissionMode = "read" | "readwrite";
type ExplicitRawSearch = { includeSubfolders: boolean; outputName: string };
type PermissionDirectory = FileSystemDirectoryHandle & {
  requestPermission?: (options: { mode: PermissionMode }) => Promise<PermissionState>;
  queryPermission?: (options: { mode: PermissionMode }) => Promise<PermissionState>;
};
type DirectoryEntries = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
};

type Folders = {
  jpgFolder: FileSystemDirectoryHandle;
  rawFolder: FileSystemDirectoryHandle;
  outputFolder: FileSystemDirectoryHandle | null;
};
type MatchStatus = "matched" | "missing" | "duplicate" | "conflict" | "existing";
type MatchRow = { jpgPath: string; rawPaths: readonly string[]; status: MatchStatus };
export type MatchFile = {
  raw: RawIndexEntry;
  source: Pick<File, "size" | "lastModified">;
  alreadyPresent: boolean;
};
export type LocalFileMatchPlan = {
  folders: Folders;
  rows: MatchRow[];
  files: MatchFile[];
  counts: Record<MatchStatus, number>;
  jpgCount: number;
  usesSidecarRatings: boolean;
  selectionMode: LocalFileMatchSelectionMode;
  transferCount: number;
  expectedBytes: number;
};

export type LocalFileMatchAction = "copy" | "move";
export type LocalFileMatchProgress = {
  processed: number;
  completed: number;
  total: number;
  currentFile: string;
  errors: number;
};
export type LocalFileMatchResult = {
  action: LocalFileMatchAction;
  completed: number;
  skipped: number;
  failures: { path: string; message: string }[];
};

const bytesPerComparison = 4 * 1024 * 1024;
const nameSorter = new Intl.Collator("ko", { numeric: true });

export async function ensureLocalFolderPermission(
  folder: FileSystemDirectoryHandle,
  mode: PermissionMode,
  prompt = true,
) {
  const directory: PermissionDirectory = folder;
  const permission = prompt
    ? await directory.requestPermission?.({ mode })
    : await directory.queryPermission?.({ mode });
  if (permission !== "granted") {
    throw new Error(`${folder.name} 폴더의 ${mode === "readwrite" ? "읽기·쓰기" : "읽기"} 권한을 허용해 주세요.`);
  }
}

export async function assertLocalFileMatchOutput({ jpgFolder, rawFolder, outputFolder }: Folders) {
  if (!outputFolder) return;
  const overlaps = await Promise.all([jpgFolder, rawFolder].map(async (input) =>
    await outputFolder.isSameEntry(input) || await outputFolder.resolve(input) !== null));
  if (overlaps.some(Boolean)) {
    throw new Error("결과 폴더는 입력 폴더 및 그 상위 폴더와 다른 곳으로 선택해 주세요.");
  }
}

export async function openLocalMatchOutputFolder(parent: FileSystemDirectoryHandle, name: string) {
  if (!name.trim() || name === "." || name === ".." || /[/\\\0]/.test(name)) {
    throw new Error("사용할 수 있는 폴더 이름을 입력해 주세요.");
  }
  return parent.getDirectoryHandle(name, { create: true });
}

function photoParts(name: string) {
  const dot = name.lastIndexOf(".");
  if (dot < 1 || name.startsWith("._")) return null;
  return { stem: normalizeRawBasename(name.slice(0, dot)), extension: name.slice(dot + 1).toLowerCase() };
}

async function* filesIn(
  root: FileSystemDirectoryHandle,
  output: FileSystemDirectoryHandle | null,
  signal: AbortSignal,
  raw: boolean,
  explicitSearch?: ExplicitRawSearch,
) {
  const outputPath = output && !explicitSearch ? await root.resolve(output) : null;
  const excludedPath = outputPath?.join("/");
  const stack = [{ folder: root, prefix: "" }];
  while (stack.length) {
    signal.throwIfAborted();
    const current = stack.pop()!;
    for await (const [name, handle] of (current.folder as DirectoryEntries).entries()) {
      signal.throwIfAborted();
      if (explicitSearch && !isRawSearchSourceName(name)) continue;
      const relativePath = current.prefix + name;
      if (handle.kind === "file") {
        yield { fileHandle: handle as FileSystemFileHandle, dirHandle: current.folder, relativePath };
        continue;
      }
      const child = handle as FileSystemDirectoryHandle;
      if (explicitSearch && (!explicitSearch.includeSubfolders || !current.prefix &&
          normalizeRawBasename(name) === normalizeRawBasename(explicitSearch.outputName))) continue;
      if (raw && /^selected_raw\d*$/i.test(name)) continue;
      if (output && !explicitSearch && (relativePath === excludedPath || await child.isSameEntry(output))) continue;
      stack.push({ folder: child, prefix: `${relativePath}/` });
    }
  }
}

export async function indexRawFiles(
  { rawFolder, outputFolder }: Pick<Folders, "rawFolder" | "outputFolder">,
  stems: ReadonlySet<string>,
  signal: AbortSignal,
  explicitSearch?: ExplicitRawSearch,
) {
  const index: RawIndex = new Map();
  const sidecars = newSidecarIndex();
  if (!stems.size) return { index, sidecars };
  for await (const raw of filesIn(rawFolder, outputFolder, signal, true, explicitSearch)) {
    const parts = photoParts(raw.fileHandle.name);
    if (parts?.extension === "xmp") indexSidecar(sidecars, raw, parts.stem);
    if (!parts || !RAW_PHOTO_EXTENSIONS.has(parts.extension) || !stems.has(parts.stem)) continue;
    const entries = index.get(parts.stem);
    if (entries) entries.push(raw);
    else index.set(parts.stem, [raw]);
  }
  return { index, sidecars };
}

type SidecarIndex = {
  byPath: Map<string, FileSystemFileHandle[]>;
  byStem: Map<string, FileSystemFileHandle[]>;
};

function newSidecarIndex(): SidecarIndex {
  return { byPath: new Map(), byStem: new Map() };
}

function fileDirectory(entry: RawIndexEntry) {
  return entry.relativePath.slice(0, entry.relativePath.lastIndexOf("/") + 1);
}

function indexSidecar(index: SidecarIndex, entry: RawIndexEntry, stem: string) {
  const qualified = photoParts(stem);
  const unqualified = qualified && (
    CAMERA_JPG_EXTENSIONS.has(qualified.extension) || RAW_PHOTO_EXTENSIONS.has(qualified.extension)
  ) ? qualified.stem : stem;
  for (const [entries, key] of [[index.byPath, fileDirectory(entry) + stem], [index.byStem, unqualified]] as const) {
    const handles = entries.get(key);
    if (handles) handles.push(entry.fileHandle);
    else entries.set(key, [entry.fileHandle]);
  }
}

export function sidecarsFor(index: SidecarIndex, entry: RawIndexEntry, stem: string, qualifiedFirst = true) {
  const directory = fileDirectory(entry);
  const qualified = index.byPath.get(directory + normalizeRawBasename(entry.fileHandle.name));
  const plain = index.byPath.get(directory + stem);
  return (qualifiedFirst ? qualified ?? plain : plain ?? qualified) ?? [];
}

async function readAdobeSidecarRating(handle: FileSystemFileHandle): Promise<number | null> {
  const file = await handle.getFile();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0x3c && bytes[1] === 0
    ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff || bytes[0] === 0 && bytes[1] === 0x3c
      ? "utf-16be" : "utf-8";
  let xml = new TextDecoder(encoding).decode(bytes);
  for (const [, prefix] of xml.matchAll(/xmlns:([\w.-]+)\s*=\s*["']http:\/\/ns\.adobe\.com\/xap\/1\.0\/["']/gu)) {
    if (prefix !== "xmp") xml = xml.replaceAll(`${prefix}:Rating`, "xmp:Rating");
  }
  return readRatingFromXmpText(xml) ?? (
    /xmp:Rating(?:\s*=\s*["'](?:0|-1)["']|[^>]*>\s*(?:0|-1)\s*<)/iu.test(xml) ? 0 : null
  );
}

async function scanLocalMatchSelection(folders: Folders, signal: AbortSignal, mode: LocalFileMatchSelectionMode) {
  const jpgs: { entry: RawIndexEntry; stem: string }[] = [];
  const jpgSidecars = newSidecarIndex();
  for await (const jpg of filesIn(folders.jpgFolder, folders.outputFolder, signal, false)) {
    const parts = photoParts(jpg.fileHandle.name);
    if (!parts) continue;
    if (parts.extension === "xmp") indexSidecar(jpgSidecars, jpg, parts.stem);
    if (CAMERA_JPG_EXTENSIONS.has(parts.extension)) jpgs.push({ entry: jpg, stem: parts.stem });
  }
  const raw = await indexRawFiles(folders, new Set(jpgs.map(({ stem }) => stem)), signal);
  if (mode === "folder") return { jpgs, rawIndex: raw.index, jpgCount: jpgs.length, usesSidecarRatings: false };
  const jpgCounts = new Map<string, number>();
  for (const { stem } of jpgs) jpgCounts.set(stem, (jpgCounts.get(stem) ?? 0) + 1);
  const selected: typeof jpgs = [];
  let usesSidecarRatings = false;
  const cachedRatings = new Map<FileSystemFileHandle, Promise<number | null>>();
  const readRating = (handle: FileSystemFileHandle) => {
    const cached = cachedRatings.get(handle);
    if (cached) return cached;
    const rating = readAdobeSidecarRating(handle);
    cachedRatings.set(handle, rating);
    return rating;
  };

  for (const jpg of jpgs) {
    signal.throwIfAborted();
    const localSidecars = sidecarsFor(jpgSidecars, jpg.entry, jpg.stem);
    const rawCandidates = raw.index.get(jpg.stem) ?? [];
    const sidecarGroups = localSidecars.length ? [localSidecars]
      : rawCandidates.map((entry) => sidecarsFor(raw.sidecars, entry, jpg.stem)).filter((handles) => handles.length > 0);
    if (mode === "rated" && !sidecarGroups.length && jpgCounts.get(jpg.stem) === 1 && rawCandidates.length <= 1) {
      // Adobe sidecars can be collected in a separate subfolder. Only use an unambiguous filename.
      const nearby = jpgSidecars.byStem.get(jpg.stem) ?? raw.sidecars.byStem.get(jpg.stem);
      if (nearby?.length === 1) sidecarGroups.push(nearby);
    }
    let foundRating = false;
    let rated = false;
    for (const sidecars of sidecarGroups) {
      if (!sidecars.length) continue;
      usesSidecarRatings = true;
      const ratings = await Promise.all(sidecars.map(readRating));
      foundRating ||= ratings.some((rating) => rating !== null);
      if (ratings.every((rating) => (rating ?? 0) >= LOCAL_FILE_MATCH_MIN_RATING)) {
        rated = true;
        break;
      }
    }
    if (mode === "rated" && !foundRating) {
      const { rating } = await readBridgeMarkFromJpegHeader(await jpg.entry.fileHandle.getFile());
      rated = (rating ?? 0) >= LOCAL_FILE_MATCH_MIN_RATING;
    }
    if (rated) selected.push(jpg);
  }
  return { jpgs: mode === "rated" || usesSidecarRatings ? selected : jpgs, rawIndex: raw.index, jpgCount: jpgs.length, usesSidecarRatings };
}

type DestinationIndex = Map<string, FileSystemHandle[]>;

export async function indexDestination(folder: FileSystemDirectoryHandle, signal: AbortSignal): Promise<DestinationIndex> {
  const index: DestinationIndex = new Map();
  for await (const [name, handle] of (folder as DirectoryEntries).entries()) {
    signal.throwIfAborted();
    const key = normalizeRawBasename(name);
    const entries = index.get(key);
    if (entries) entries.push(handle);
    else index.set(key, [handle]);
  }
  return index;
}

function destinationEntries(index: DestinationIndex, name: string) {
  return index.get(normalizeRawBasename(name)) ?? [];
}

async function sameContents(source: File, destination: File, signal: AbortSignal) {
  if (source.size !== destination.size) return false;
  for (let offset = 0; offset < source.size; offset += bytesPerComparison) {
    signal.throwIfAborted();
    const end = offset + bytesPerComparison;
    const [original, result] = await Promise.all([
      source.slice(offset, end).arrayBuffer(),
      destination.slice(offset, end).arrayBuffer(),
    ]);
    const left = new Uint8Array(original);
    const right = new Uint8Array(result);
    for (let index = 0; index < left.length; index += 1) {
      if (left[index] !== right[index]) return false;
    }
  }
  return true;
}

function sameSnapshot(left: MatchFile["source"], right: MatchFile["source"]) {
  return left.size === right.size && left.lastModified === right.lastModified;
}

export async function verifyLocalFileMatch(
  folders: Folders,
  signal: AbortSignal,
  selectionMode: LocalFileMatchSelectionMode = "auto",
): Promise<LocalFileMatchPlan> {
  await assertLocalFileMatchOutput(folders);
  const [{ jpgs, rawIndex, jpgCount, usesSidecarRatings }, destinations] = await Promise.all([
    scanLocalMatchSelection(folders, signal, selectionMode),
    folders.outputFolder ? indexDestination(folders.outputFolder, signal) : new Map(),
  ]);
  const outcomes = new Map<string, Omit<MatchRow, "jpgPath">>();
  const files: MatchFile[] = [];
  let expectedBytes = 0;
  let transferCount = 0;

  for (const stem of new Set(jpgs.map((jpg) => jpg.stem))) {
    signal.throwIfAborted();
    const raws = rawIndex.get(stem) ?? [];
    const rawPaths = raws.map((entry) => entry.relativePath);
    if (raws.length !== 1) {
      outcomes.set(stem, { rawPaths, status: raws.length ? "duplicate" : "missing" });
      continue;
    }
    const [raw] = raws;
    const source = await raw.fileHandle.getFile();
    const matches = destinationEntries(destinations, raw.fileHandle.name);
    let status: MatchStatus = "matched";
    if (matches.length > 0) {
      const [destination] = matches;
      status = matches.length === 1 && destination.kind === "file"
        && !await destination.isSameEntry(raw.fileHandle)
        && await sameContents(source, await (destination as FileSystemFileHandle).getFile(), signal)
        ? "existing" : "conflict";
    }
    outcomes.set(stem, { status, rawPaths });
    if (status === "conflict") continue;
    const alreadyPresent = status === "existing";
    files.push({ raw, source: { size: source.size, lastModified: source.lastModified }, alreadyPresent });
    if (!alreadyPresent) {
      transferCount += 1;
      expectedBytes += source.size;
    }
  }

  const counts = { matched: 0, missing: 0, duplicate: 0, conflict: 0, existing: 0 };
  const rows = jpgs.sort((a, b) => nameSorter.compare(a.entry.relativePath, b.entry.relativePath))
    .map(({ entry, stem }) => {
      const outcome = outcomes.get(stem)!;
      counts[outcome.status] += 1;
      return { jpgPath: entry.relativePath, ...outcome };
    });
  return { folders, rows, files, counts, jpgCount, usesSidecarRatings, selectionMode, transferCount, expectedBytes };
}

/**
 * Browser handles are used for reading and for matching identity only.
 * Mac Studio writes the actual RAW files and preserves native metadata.
 */
export async function executeLocalFileMatch(
  plan: LocalFileMatchPlan,
  action: LocalFileMatchAction,
  signal: AbortSignal,
  onProgress: (progress: LocalFileMatchProgress) => void,
  workerOnline: boolean | null,
): Promise<LocalFileMatchResult> {
  if (workerOnline !== true) throw new Error("Mac Studio Worker를 연결해 주세요.");
  const { rawFolder, outputFolder } = plan.folders;
  if (!outputFolder) throw new Error("결과 폴더를 선택해 주세요.");
  await assertLocalFileMatchOutput(plan.folders);
  const destination = await rawFolder.resolve(outputFolder);
  if (!destination?.length) throw new Error("Mac Studio가 확인할 수 있도록 RAW 검색 폴더 안에 결과 폴더를 선택해 주세요.");
  const current = await verifyLocalFileMatch(plan.folders, signal, plan.selectionMode);
  if (plan.usesSidecarRatings && !current.usesSidecarRatings) throw new Error("검증할 때 사용한 사이드카를 찾을 수 없습니다. 다시 검증해 주세요.");
  const currentFiles = new Map(current.files.map((file) => [file.raw.relativePath, file]));
  const result: LocalFileMatchResult = { action, completed: 0, skipped: 0, failures: [] };
  const selected: MatchFile[] = [];
  for (const file of plan.files) {
    signal.throwIfAborted();
    const latest = currentFiles.get(file.raw.relativePath);
    if (!latest || !sameSnapshot(file.source, latest.source) || !await latest.raw.fileHandle.isSameEntry(file.raw.fileHandle)) {
      result.failures.push({ path: file.raw.relativePath, message: "RAW 또는 셀렉 결과가 바뀌었습니다. 다시 검증해 주세요." });
    } else {
      selected.push(latest);
    }
  }
  if (!selected.length) return result;
  const folder = await resolveDroppedRawSearchFolder(rawFolder, ["nas"], signal);
  signal.throwIfAborted();
  const copied = await runRemoteRawMatchCopy({
    rawRootPath: folder.path,
    items: selected.map((file) => ({
      rawPath: file.raw.relativePath,
      destDir: destination.join("/"),
      rawAction: file.alreadyPresent ? "copy" : action,
      rawExpectedSize: file.source.size,
      rawExpectedCaptureTimeMs: null,
      rawExpectedLastModifiedMs: file.source.lastModified,
    })),
    logRows: [],
  }, {
    workerOnline, signal, onJob: (job) => {
      if (job.progress) onProgress({
        processed: job.progress.current + result.skipped, completed: result.skipped,
        total: plan.files.length, currentFile: job.progress.message, errors: result.failures.length,
      });
    },
  });
  result.completed = action === "move" ? copied.rawMoved : copied.copied;
  result.skipped += copied.alreadyCopied;
  result.failures.push(...copied.failures.map((failure) => ({ path: failure.path, message: failure.error })));
  return result;
}
