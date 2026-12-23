import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const ATTRIBUTE_TIME_TOLERANCE_SECONDS = 2;
export const CREATION_TIME_MISMATCH = "생성일 불일치";
export const ADDED_QUARANTINE_ATTRIBUTE = "복사본에 격리 속성이 추가됨";
export const ADDED_DOWNLOAD_SOURCE_ATTRIBUTE = "복사본에 다운로드 출처 속성이 추가됨";

export const RAW_DOWNLOAD_MARK_ATTRIBUTES = [
  "com.apple.quarantine",
  "com.apple.metadata:kMDItemWhereFroms",
] as const;

const FINDER_INFO_ATTRIBUTE = "com.apple.FinderInfo";
const OPEN_WITH_ATTRIBUTE = "com.apple.LaunchServices.OpenWith";

export function isFileOpenAttributeMismatch(reason: string) {
  return reason === `확장속성 차이: ${FINDER_INFO_ATTRIBUTE}` || reason === `확장속성 차이: ${OPEN_WITH_ATTRIBUTE}`;
}

function changesFileOpening(name: string, source: string | undefined, destination: string | undefined) {
  if (name === OPEN_WITH_ATTRIBUTE) return source !== destination;
  if (name !== FINDER_INFO_ATTRIBUTE) return false;
  // The first eight bytes contain Finder's file type and creator codes.
  const typeAndCreator = (value: string | undefined) => (value ?? "").slice(0, 16).padEnd(16, "0");
  return typeAndCreator(source) !== typeAndCreator(destination);
}

export type FileAttributeSnapshot = {
  size: number;
  mtimeSeconds: number;
  birthtimeSeconds: number;
  device: number;
  xattrs: Record<string, string>;
};

async function readXattrs(filePath: string): Promise<Record<string, string>> {
  if (process.platform !== "darwin") return {};
  const { stdout } = await execFileAsync("/usr/bin/xattr", [filePath], { maxBuffer: 4 * 1024 * 1024 });
  const names = stdout.split(/\r?\n/u).map((value) => value.trim()).filter(Boolean).sort();
  const values = await Promise.all(names.map(async (name) => {
    const result = await execFileAsync("/usr/bin/xattr", ["-px", name, filePath], { maxBuffer: 4 * 1024 * 1024 });
    return [name, result.stdout.replace(/\s+/gu, "").toLocaleLowerCase("en-US")] as const;
  }));
  return Object.fromEntries(values);
}

async function darwinStatSeconds(filePath: string, format: "%m" | "%B", fallback: number): Promise<number> {
  if (process.platform !== "darwin") return Math.trunc(fallback / 1000);
  const { stdout } = await execFileAsync("/usr/bin/stat", ["-f", format, filePath]);
  const value = Number(stdout.trim());
  return Number.isFinite(value) ? value : Math.trunc(fallback / 1000);
}

export async function readFileAttributeSnapshot(filePath: string): Promise<FileAttributeSnapshot> {
  const metadata = await stat(filePath);
  return {
    size: metadata.size,
    mtimeSeconds: await darwinStatSeconds(filePath, "%m", metadata.mtimeMs),
    birthtimeSeconds: await darwinStatSeconds(filePath, "%B", metadata.birthtimeMs),
    device: Number(metadata.dev),
    xattrs: await readXattrs(filePath),
  };
}

export async function assertNoRawDownloadMarks(filePath: string) {
  const snapshot = await readFileAttributeSnapshot(filePath);
  const marked = RAW_DOWNLOAD_MARK_ATTRIBUTES.filter((name) => name in snapshot.xattrs);
  if (marked.length) throw new Error(`RAW 다운로드 표시가 남아 있습니다: ${marked.join(", ")}`);
}

export function verifyFileAttributeSnapshot(
  source: FileAttributeSnapshot,
  destination: FileAttributeSnapshot,
  strict = false,
  requireCleanDownloadMarks = false,
): { ok: boolean; reasons: string[]; warnings: string[] } {
  const reasons: string[] = [];
  const warnings: string[] = [];
  if (source.size !== destination.size) reasons.push(`크기 불일치 ${destination.size}/${source.size}`);
  const timeTolerance = strict ? 0 : ATTRIBUTE_TIME_TOLERANCE_SECONDS;
  if (Math.abs(source.mtimeSeconds - destination.mtimeSeconds) > timeTolerance) reasons.push("수정일 불일치");
  if (Math.abs(source.birthtimeSeconds - destination.birthtimeSeconds) > timeTolerance) reasons.push(CREATION_TIME_MISMATCH);
  for (const name of RAW_DOWNLOAD_MARK_ATTRIBUTES) {
    if ((requireCleanDownloadMarks || !(name in source.xattrs)) && name in destination.xattrs) {
      reasons.push(name === "com.apple.quarantine"
        ? ADDED_QUARANTINE_ATTRIBUTE
        : ADDED_DOWNLOAD_SOURCE_ATTRIBUTE);
    }
  }
  const xattrNames = new Set([...Object.keys(source.xattrs), ...Object.keys(destination.xattrs)]);
  for (const name of xattrNames) {
    if (!strict && RAW_DOWNLOAD_MARK_ATTRIBUTES.includes(name as typeof RAW_DOWNLOAD_MARK_ATTRIBUTES[number])) continue;
    if (source.xattrs[name] === destination.xattrs[name]) continue;
    // macOS can assign its own provenance to the copy. Strict copies still verify SHA-256.
    const mismatches = (strict && name !== "com.apple.provenance")
      || changesFileOpening(name, source.xattrs[name], destination.xattrs[name]) ? reasons : warnings;
    mismatches.push(`확장속성 차이: ${name}`);
  }
  return { ok: reasons.length === 0, reasons, warnings };
}
