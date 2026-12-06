import { CAMERA_JPG_EXTENSIONS, RAW_PHOTO_EXTENSIONS } from "@/lib/photo/extensions";
import { normalizeRawBasename } from "@/lib/selectMatch/rawIndexRules";
import type { RawIndex, RawIndexEntry } from "@/lib/selectMatch/rawIndexTypes";

export const LOCAL_FILE_MATCH_OUTPUT_NAME = "Selected_RAW";

type PermissionMode = "read" | "readwrite";
type PermissionDirectory = FileSystemDirectoryHandle & {
  requestPermission?: (options: { mode: PermissionMode }) => Promise<PermissionState>;
  queryPermission?: (options: { mode: PermissionMode }) => Promise<PermissionState>;
};
type DirectoryEntries = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
};
type WritableOptions = FileSystemCreateWritableOptions & { mode: "exclusive" };

type Folders = {
  jpgFolder: FileSystemDirectoryHandle;
  rawFolder: FileSystemDirectoryHandle;
  outputFolder: FileSystemDirectoryHandle | null;
};
type MatchStatus = "matched" | "missing" | "duplicate" | "conflict" | "existing";
type MatchRow = { jpgPath: string; rawPaths: readonly string[]; status: MatchStatus };
type MatchFile = {
  raw: RawIndexEntry;
  source: Pick<File, "size" | "lastModified">;
  alreadyPresent: boolean;
};
export type LocalFileMatchPlan = {
  folders: Folders;
  rows: MatchRow[];
  files: MatchFile[];
  counts: Record<MatchStatus, number>;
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

const lockName = "olivia-local-file-match";
const bytesPerComparison = 4 * 1024 * 1024;
const nameSorter = new Intl.Collator("ko", { numeric: true });

function isErrorNamed(error: unknown, name: string) {
  return error instanceof DOMException && error.name === name;
}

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

export function supportsLocalFileMatchMove(): boolean {
  return typeof FileSystemDirectoryHandle !== "undefined"
    && typeof FileSystemDirectoryHandle.prototype.removeEntry === "function";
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
) {
  const outputPath = output && await root.resolve(output);
  const excludedPath = outputPath?.join("/");
  const stack = [{ folder: root, prefix: "" }];
  while (stack.length) {
    signal.throwIfAborted();
    const current = stack.pop()!;
    for await (const [name, handle] of (current.folder as DirectoryEntries).entries()) {
      signal.throwIfAborted();
      const relativePath = current.prefix + name;
      if (handle.kind === "file") {
        yield { fileHandle: handle as FileSystemFileHandle, dirHandle: current.folder, relativePath };
        continue;
      }
      const child = handle as FileSystemDirectoryHandle;
      if (raw && /^selected_raw\d*$/i.test(name)) continue;
      if (output && (relativePath === excludedPath || await child.isSameEntry(output))) continue;
      stack.push({ folder: child, prefix: `${relativePath}/` });
    }
  }
}

async function indexRawFiles(
  { rawFolder, outputFolder }: Folders,
  stems: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<RawIndex> {
  const index: RawIndex = new Map();
  if (!stems.size) return index;
  for await (const raw of filesIn(rawFolder, outputFolder, signal, true)) {
    const parts = photoParts(raw.fileHandle.name);
    if (!parts || !RAW_PHOTO_EXTENSIONS.has(parts.extension) || !stems.has(parts.stem)) continue;
    const entries = index.get(parts.stem);
    if (entries) entries.push(raw);
    else index.set(parts.stem, [raw]);
  }
  return index;
}

type DestinationIndex = Map<string, FileSystemHandle[]>;

async function indexDestination(folder: FileSystemDirectoryHandle, signal: AbortSignal) {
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

export async function verifyLocalFileMatch(folders: Folders, signal: AbortSignal): Promise<LocalFileMatchPlan> {
  await assertLocalFileMatchOutput(folders);
  const jpgs: { path: string; stem: string }[] = [];
  const stems = new Set<string>();
  for await (const jpg of filesIn(folders.jpgFolder, folders.outputFolder, signal, false)) {
    const parts = photoParts(jpg.fileHandle.name);
    if (!parts || !CAMERA_JPG_EXTENSIONS.has(parts.extension)) continue;
    jpgs.push({ path: jpg.relativePath, stem: parts.stem });
    stems.add(parts.stem);
  }
  const [rawIndex, destinations] = await Promise.all([
    indexRawFiles(folders, stems, signal),
    folders.outputFolder ? indexDestination(folders.outputFolder, signal) : new Map(),
  ]);
  const outcomes = new Map<string, Omit<MatchRow, "jpgPath">>();
  const files: MatchFile[] = [];
  let expectedBytes = 0;
  let transferCount = 0;

  for (const stem of stems) {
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
  const rows = jpgs.sort((a, b) => nameSorter.compare(a.path, b.path)).map(({ path, stem }) => {
    const outcome = outcomes.get(stem)!;
    counts[outcome.status] += 1;
    return { jpgPath: path, ...outcome };
  });
  return { folders, rows, files, counts, transferCount, expectedBytes };
}

async function findFile(folder: FileSystemDirectoryHandle, name: string) {
  try {
    return await folder.getFileHandle(name);
  } catch (error) {
    if (isErrorNamed(error, "NotFoundError")) return null;
    throw error;
  }
}

async function copyIntoFreeEntry(source: File, output: FileSystemDirectoryHandle, signal: AbortSignal) {
  signal.throwIfAborted();
  if (await findFile(output, source.name)) throw new Error("결과 폴더에 같은 이름의 파일이 생겼습니다.");
  const destination = await output.getFileHandle(source.name, { create: true });
  const reserved = await destination.getFile();
  if (reserved.size !== 0) throw new Error("결과 폴더에 같은 이름의 파일이 생겼습니다.");

  const options: WritableOptions = { mode: "exclusive" };
  let writer: FileSystemWritableFileStream | undefined;
  try {
    writer = await destination.createWritable(options);
    await source.stream().pipeTo(writer, { preventClose: true, signal });
    if (!sameSnapshot(reserved, await destination.getFile())) {
      throw new Error("저장 중 결과 파일이 변경되었습니다.");
    }
    signal.throwIfAborted();
    await writer.close();
  } catch (error) {
    await writer?.abort().catch(() => undefined);
    // Only clean up the empty entry reserved by this copy. Leave a changed or published file for review.
    const current = await findFile(output, source.name).catch(() => null);
    if (writer && current && await current.isSameEntry(destination) &&
      await current.getFile().then((file) => sameSnapshot(reserved, file), () => false)) {
      await output.removeEntry(source.name).catch(() => undefined);
    }
    throw error;
  }
  return destination;
}

async function sourceIfUnchanged({ raw, source }: MatchFile) {
  const current = await raw.dirHandle.getFileHandle(raw.fileHandle.name);
  const file = await current.getFile();
  if (!await current.isSameEntry(raw.fileHandle) || !sameSnapshot(source, file)) {
    throw new Error("검증 이후 RAW가 변경되었습니다. 다시 검증해 주세요.");
  }
  return file;
}

async function verifyResultFile(
  file: MatchFile,
  output: FileSystemDirectoryHandle,
  destination: FileSystemFileHandle,
  signal: AbortSignal,
) {
  const [source, resultHandle] = await Promise.all([sourceIfUnchanged(file), output.getFileHandle(destination.name)]);
  if (!await resultHandle.isSameEntry(destination) || await resultHandle.isSameEntry(file.raw.fileHandle)) {
    throw new Error("결과 파일의 위치가 변경되었습니다.");
  }
  const result = await resultHandle.getFile();
  if (!await sameContents(source, result, signal)
    || !sameSnapshot(source, await sourceIfUnchanged(file))
    || !sameSnapshot(result, await resultHandle.getFile())) {
    throw new Error("결과 파일이 검증한 RAW와 일치하지 않습니다.");
  }
  return { size: result.size, lastModified: result.lastModified };
}

export async function executeLocalFileMatch(
  plan: LocalFileMatchPlan,
  action: LocalFileMatchAction,
  signal: AbortSignal,
  onProgress: (progress: LocalFileMatchProgress) => void,
): Promise<LocalFileMatchResult> {
  const { rawFolder, outputFolder: output } = plan.folders;
  if (!output) throw new Error("결과 폴더를 선택해 주세요.");
  // Start permission requests from the confirmation click, before the scan or lock wait.
  if (action === "move") {
    await Promise.all([
      ensureLocalFolderPermission(rawFolder, "readwrite"),
      ensureLocalFolderPermission(output, "readwrite", false),
    ]);
  } else {
    await ensureLocalFolderPermission(output, "readwrite");
  }

  const run = async () => {
    await assertLocalFileMatchOutput(plan.folders);
    const result: LocalFileMatchResult = { action, completed: 0, skipped: 0, failures: [] };
    const verified: {
      path: string;
      destination: FileSystemFileHandle;
      snapshot: MatchFile["source"];
      alreadyPresent: boolean;
    }[] = [];
    const total = plan.files.length;
    const report = (processed: number, currentFile: string) => onProgress({
      processed, completed: result.completed + result.skipped, total, currentFile, errors: result.failures.length,
    });
    report(0, "검증한 파일 다시 확인 중");
    const [destinations, rawIndex] = await Promise.all([
      indexDestination(output, signal),
      indexRawFiles(plan.folders, new Set(plan.files.map(({ raw }) => photoParts(raw.fileHandle.name)!.stem)), signal),
    ]);
    for (const [index, file] of plan.files.entries()) {
      signal.throwIfAborted();
      const { raw } = file;
      report(index, raw.fileHandle.name);
      try {
        const current = rawIndex.get(photoParts(raw.fileHandle.name)!.stem);
        if (current?.length !== 1 || current[0].relativePath !== raw.relativePath ||
          !await current[0].fileHandle.isSameEntry(raw.fileHandle)) {
          throw new Error("RAW 검색 결과가 바뀌었습니다. 다시 검증해 주세요.");
        }
        const source = await sourceIfUnchanged(file);
        const candidates = destinationEntries(destinations, source.name);
        const [existing] = candidates;
        if (candidates.length > 1 || (existing && existing.kind !== "file")) {
          throw new Error("결과 폴더에 같은 이름의 항목이 있습니다.");
        }
        const existingFile = (existing as FileSystemFileHandle | undefined) ?? await findFile(output, source.name);
        if (file.alreadyPresent && !existingFile) throw new Error("기존 결과 파일이 사라졌습니다. 다시 검증해 주세요.");
        const destination = existingFile ?? await copyIntoFreeEntry(source, output, signal);
        const snapshot = await verifyResultFile(file, output, destination, signal);
        if (existingFile) {
          result.skipped += 1;
        } else {
          signal.throwIfAborted();
          if (action === "move") {
            try {
              await raw.dirHandle.removeEntry(raw.fileHandle.name);
            } catch (error) {
              throw new Error("결과 파일은 확인했으나 원본 제거에 실패했습니다. 두 위치를 확인해 주세요.", { cause: error });
            }
          }
          result.completed += 1;
        }
        verified.push({ path: raw.relativePath, destination, snapshot, alreadyPresent: Boolean(existingFile) });
      } catch (error) {
        signal.throwIfAborted();
        result.failures.push({ path: raw.relativePath, message: error instanceof Error ? error.message : "파일 처리 오류" });
      }
      report(index + 1, raw.fileHandle.name);
    }
    if (verified.length) report(total, "결과 폴더 재검증 중");
    for (const { path, destination, snapshot, alreadyPresent } of verified) {
      signal.throwIfAborted();
      try {
        const current = await output.getFileHandle(destination.name);
        if (!await current.isSameEntry(destination) || !sameSnapshot(snapshot, await current.getFile())) {
          throw new Error("파일의 위치 또는 내용이 변경되었습니다.");
        }
      } catch (error) {
        if (alreadyPresent) result.skipped -= 1;
        else result.completed -= 1;
        result.failures.push({ path, message: `최종 결과를 확인할 수 없습니다. ${error instanceof Error ? error.message : ""}`.trim() });
      }
    }
    report(total, "");
    return result;
  };

  return navigator.locks.request(lockName, { signal }, run);
}
