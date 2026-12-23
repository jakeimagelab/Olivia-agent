import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, readdir, realpath, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { RAW_PHOTO_EXTENSIONS, isHiddenSystemFile } from "@/lib/photo/extensions";
import { normalizeRawDownloadMarksPath, type RawDownloadMarksCleanupResult } from "../rawDownloadMarks";
import { resolveBridgeRawSearchDirectory } from "./bridgeRawSearchFolders";
import { RAW_DOWNLOAD_MARK_ATTRIBUTES, readFileAttributeSnapshot } from "./rawMatchFileAttributes";

const nativeRemoveScript = `
ObjC.import("Foundation");
ObjC.bindFunction("fremovexattr", ["int", ["int", "char *", "int"]]);
function run(argv) {
  for (const name of argv) {
    if ($.fremovexattr(3, name, 0) !== 0) throw new Error("fremovexattr failed: " + name);
  }
}
`;

function removeDownloadMarks(fd: number, names: readonly string[]) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", nativeRemoveScript, ...names], {
      stdio: ["ignore", "ignore", "ignore", fd],
    });
    child.once("error", reject);
    child.once("close", (code) => code === 0 ? resolve() : reject(new Error("다운로드 표시를 제거하지 못했습니다.")));
  });
}

async function hashContents(file: FileHandle) {
  const hash = createHash("sha256");
  for await (const chunk of file.createReadStream({ start: 0, autoClose: false })) hash.update(chunk);
  return hash.digest("hex");
}

function sameFile(a: Stats, b: Stats) {
  return a.isFile() && b.isFile() && a.ino !== 0 && a.dev === b.dev && a.ino === b.ino
    && a.nlink === 1 && b.nlink === 1 && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

async function cleanFile(filePath: string) {
  if ((await realpath(filePath)).normalize("NFC") !== filePath.normalize("NFC")) throw new Error("연결된 경로는 정리할 수 없습니다.");
  const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await file.stat();
    if (!sameFile(metadata, await lstat(filePath))) throw new Error("원본과 연결된 파일이거나 파일 위치가 변경되었습니다.");
    const before = await readFileAttributeSnapshot(filePath);
    const names = RAW_DOWNLOAD_MARK_ATTRIBUTES.filter((name) => name in before.xattrs);
    if (!names.length) return false;
    const hash = await hashContents(file);
    if (!sameFile(metadata, await lstat(filePath)) || metadata.ctimeMs !== (await file.stat()).ctimeMs) throw new Error("정리 도중 파일이 변경되었습니다.");
    await removeDownloadMarks(file.fd, names);
    const after = await readFileAttributeSnapshot(filePath);
    if (!sameFile(metadata, await lstat(filePath)) || !sameFile(metadata, await file.stat()) || hash !== await hashContents(file)) {
      throw new Error("RAW 무결성 검증 실패");
    }
    const expected = { ...before.xattrs };
    for (const name of RAW_DOWNLOAD_MARK_ATTRIBUTES) delete expected[name];
    if (before.birthtimeSeconds !== after.birthtimeSeconds || Object.keys({ ...expected, ...after.xattrs }).some((name) => expected[name] !== after.xattrs[name])) {
      throw new Error("확장속성 정리 검증 실패");
    }
    return true;
  } finally {
    await file.close();
  }
}

export async function cleanRawDownloadMarks(outputDir: unknown, options: {
  shouldCancel?: () => Promise<boolean>;
  onProgress?: (current: number, total: number, message: string) => Promise<void>;
} = {}): Promise<RawDownloadMarksCleanupResult> {
  if (process.platform !== "darwin") throw new Error("Mac Studio에서만 다운로드 표시를 정리할 수 있습니다.");
  const directory = await resolveBridgeRawSearchDirectory(normalizeRawDownloadMarksPath(outputDir));
  const files: string[] = [];
  async function visit(folder: string) {
    if ((await realpath(folder)).normalize("NFC") !== folder.normalize("NFC")) throw new Error("연결된 폴더는 정리할 수 없습니다.");
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (isHiddenSystemFile(entry.name)) continue;
      const child = path.join(folder, entry.name);
      if (entry.isDirectory()) await visit(child);
      else if (RAW_PHOTO_EXTENSIONS.has(path.extname(entry.name).slice(1).toLowerCase())) files.push(child);
    }
  }
  await visit(directory);
  const result: RawDownloadMarksCleanupResult = { ok: true, outputDir: directory, cleaned: 0, alreadyClean: 0, failed: 0, canceled: false, failures: [] };
  for (const [index, file] of files.entries()) {
    if (await options.shouldCancel?.()) { result.canceled = true; break; }
    try {
      if (await cleanFile(file)) result.cleaned++;
      else result.alreadyClean++;
    } catch (error) {
      result.failed++;
      result.failures.push({ path: path.relative(directory, file), error: error instanceof Error ? error.message : String(error) });
    }
    await options.onProgress?.(index + 1, files.length, path.basename(file));
  }
  return result;
}
