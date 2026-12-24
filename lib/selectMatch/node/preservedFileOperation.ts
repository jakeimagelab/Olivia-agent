import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  link,
  lstat,
  open,
  realpath,
  rename,
  rm,
  stat,
  unlink,
} from "node:fs/promises";
import path from "node:path";
import { RAW_PHOTO_EXTENSIONS } from "@/lib/photo/extensions";
import { promisify } from "node:util";

import {
  assertNoRawDownloadMarks,
  ADDED_DOWNLOAD_SOURCE_ATTRIBUTE,
  ADDED_QUARANTINE_ATTRIBUTE,
  ATTRIBUTE_TIME_TOLERANCE_SECONDS,
  CREATION_TIME_MISMATCH,
  isFileOpenAttributeMismatch,
  readFileAttributeSnapshot,
  verifyFileAttributeSnapshot,
  type FileAttributeSnapshot,
} from "@/lib/selectMatch/node/rawMatchFileAttributes";

const execFileAsync = promisify(execFile);
const DESTINATION_CONFLICT = "대상 폴더에 같은 이름의 다른 파일이 있습니다";
const isRaw = (file: string) => RAW_PHOTO_EXTENSIONS.has(path.extname(file).slice(1).toLowerCase());

export type PreservedOperationResult = {
  source: string;
  destination: string;
  attributeVerified: true;
  moved: boolean;
  alreadyExisted: boolean;
  warnings: string[];
};

async function entryIfPresent(filePath: string): Promise<Stats | null> {
  try {
    return await lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function fileSystemEntryExists(filePath: string): Promise<boolean> {
  return Boolean(await entryIfPresent(filePath));
}

function isSameFile(current: Stats | null, original: Stats): boolean {
  return Boolean(current && current.dev === original.dev && current.ino === original.ino
    && current.size === original.size && current.mtimeMs === original.mtimeMs && current.ctimeMs === original.ctimeMs);
}

async function assertUnchanged(filePath: string, original: Stats): Promise<void> {
  if (!isSameFile(await entryIfPresent(filePath), original)) throw new Error("작업 도중 파일이 변경되었습니다");
}

async function removeIfUnchanged(filePath: string, original: Stats): Promise<void> {
  if (isSameFile(await entryIfPresent(filePath), original)) await unlink(filePath);
}

// Reserve the exact name on the filesystem before renaming over our own empty entry.
// Exclusive creation also works on exFAT, where hard-link publication is unavailable.
async function renameIntoFreePath(source: string, destination: string): Promise<void> {
  const reservation = await open(destination, "wx").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new Error(DESTINATION_CONFLICT, { cause: error });
    throw error;
  });
  let reserved: Stats | undefined;
  try {
    // An open destination handle can prevent an SMB server from replacing the reservation.
    try {
      reserved = await reservation.stat();
    } finally {
      await reservation.close();
    }
    await assertUnchanged(destination, reserved);
    await rename(source, destination);
  } catch (error) {
    if (reserved) await removeIfUnchanged(destination, reserved).catch(() => undefined);
    throw error;
  }
}

// copyfile(3): COPYFILE_ALL = COPYFILE_ACL | COPYFILE_STAT | COPYFILE_XATTR | COPYFILE_DATA.
// Pass the already-open file descriptors to the macOS implementation so the
// fallback preserves Finder metadata without opening or overwriting a path again.
const nativeCopyScript = `
ObjC.import("Foundation");
ObjC.bindFunction("fcopyfile", ["int", ["int", "int", "void *", "uint32_t"]]);
function run() {
  const COPYFILE_ALL = 15;
  if ($.fcopyfile(3, 4, null, COPYFILE_ALL) !== 0) throw new Error("fcopyfile failed");
}
`;

function copyNativeAttributes(sourceFd: number, destinationFd: number) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", nativeCopyScript], {
      stdio: ["ignore", "ignore", "ignore", sourceFd, destinationFd],
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error("macOS 파일 속성 보존 복사에 실패했습니다."));
    });
  });
}

const creationTimeScript = `
ObjC.import("Foundation");
function run([file, seconds]) {
  const attributes = $({ NSFileCreationDate: $.NSDate.dateWithTimeIntervalSince1970(Number(seconds)) });
  if (!$.NSFileManager.defaultManager.setAttributesOfItemAtPathError(attributes, file, null)) throw new Error("creation date failed");
}
`;

/** Changes only the creation date. The caller still verifies every attribute afterwards. */
export async function restoreCreationTime(file: string, birthtimeMs: number) {
  await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", creationTimeScript, file, String(birthtimeMs / 1000)]);
}

async function copyNativeExclusive(source: string, destination: string, version: Stats): Promise<Stats> {
  const original = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!isSameFile(await original.stat(), version)) throw new Error("작업 도중 파일이 변경되었습니다");
    const target = await open(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      version.mode & 0o777).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code === "EEXIST") throw new Error(DESTINATION_CONFLICT, { cause });
      throw cause;
    });
    let failedVersion: Stats | undefined;
    try {
      try {
        await copyNativeAttributes(original.fd, target.fd);
        // Some SMB servers replace the modification time during copy.
        if ((await target.stat()).mtimeMs !== version.mtimeMs) await target.utimes(version.atime, version.mtime);
        const copied = await target.stat();
        await assertUnchanged(destination, copied);
        await assertUnchanged(source, version);
        return copied;
      } catch (error) {
        failedVersion = await target.stat().catch(() => undefined);
        throw error;
      } finally {
        await target.close();
      }
    } finally {
      if (failedVersion && failedVersion.ino !== 0) await removeIfUnchanged(destination, failedVersion).catch(() => undefined);
    }
  } finally {
    await original.close();
  }
}

type CopyPublication = { kind: "renamed" | "uncertain" | "linked" } | { kind: "copied"; metadata: Stats };

// SMB can return EIO before or after committing a rename. Never retry by replacing
// an existing path. Only publish from our verified temporary copy, never the original.
async function publishCopy(temporary: string, destination: string, version: Stats): Promise<CopyPublication> {
  try {
    await renameIntoFreePath(temporary, destination);
    return { kind: "renamed" };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException;
    if (failure.code !== "EIO" || failure.syscall !== "rename") throw error;
    const remaining = await entryIfPresent(temporary);
    const final = await entryIfPresent(destination);
    if (!remaining && final?.isFile()) return { kind: "uncertain" };
    if (final) throw new Error(DESTINATION_CONFLICT, { cause: error });
    if (!isSameFile(remaining, version)) throw error;
  }

  try {
    await link(temporary, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") throw new Error(DESTINATION_CONFLICT, { cause: error });
    if (!code || !["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM", "EXDEV", "EACCES", "EIO"].includes(code)) throw error;
    return { kind: "copied", metadata: await copyNativeExclusive(temporary, destination, version) };
  }
  return { kind: "linked" };
}

async function sha256(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  for await (const chunk of file.createReadStream()) hash.update(chunk);
  return hash.digest("hex");
}

async function sameContents(source: string, destination: string): Promise<boolean> {
  const [sourceHash, destinationHash] = await Promise.all([sha256(source), sha256(destination)]);
  return sourceHash === destinationHash;
}

async function verifyCopiedFile(
  source: string,
  sourceSnapshot: FileAttributeSnapshot,
  destination: string,
  contentVerifiedWarnings: ReadonlyMap<string, string>,
  bytesAlreadyVerified = false,
  strict = false,
) {
  const checked = verifyFileAttributeSnapshot(sourceSnapshot, await readFileAttributeSnapshot(destination), strict, isRaw(source));
  if (checked.ok) return { warnings: checked.warnings, bytesAlreadyVerified };
  const warnings = [...checked.warnings];
  for (const reason of checked.reasons) {
    const warning = contentVerifiedWarnings.get(reason);
    if (!warning) throw new Error(`속성 확인 실패: ${checked.reasons.join(", ")}`);
    warnings.push(warning);
  }
  if (!bytesAlreadyVerified && !await sameContents(source, destination)) throw new Error("복사본 SHA-256 불일치");
  return { warnings, bytesAlreadyVerified: true };
}

async function verifyExistingCopy(
  source: string,
  sourceSnapshot: FileAttributeSnapshot,
  sourceMetadata: Stats,
  destination: string,
  destinationMetadata: Stats,
  strict: boolean,
) {
  if (!destinationMetadata.isFile()) throw new Error("대상 항목이 안전한 파일이 아닙니다");
  const destinationSnapshot = await readFileAttributeSnapshot(destination);
  if (sourceSnapshot.size !== destinationSnapshot.size
    || Math.abs(sourceSnapshot.mtimeSeconds - destinationSnapshot.mtimeSeconds) > ATTRIBUTE_TIME_TOLERANCE_SECONDS
    || !await sameContents(source, destination)) {
    throw new Error(DESTINATION_CONFLICT);
  }
  await assertUnchanged(source, sourceMetadata);
  await assertUnchanged(destination, destinationMetadata);
  const checked = verifyFileAttributeSnapshot(sourceSnapshot, destinationSnapshot, strict, isRaw(source));
  if (strict && ((destinationMetadata.mode & 0o777) !== (sourceMetadata.mode & 0o777) || !checked.ok)) {
    throw new Error("기존 파일 속성 불일치: " + (checked.reasons.join(", ") || "권한 차이"));
  }
  const forbiddenReasons = checked.reasons.filter((reason) => isFileOpenAttributeMismatch(reason) || reason === ADDED_DOWNLOAD_SOURCE_ATTRIBUTE
    || reason === ADDED_QUARANTINE_ATTRIBUTE);
  if (forbiddenReasons.length) throw new Error("속성 확인 실패: " + forbiddenReasons.join(", "));
  return [
    ...checked.warnings,
    ...checked.reasons,
  ];
}

/** Checks the same identity and attributes as a strict copy, without writing either file. */
export async function checkExistingPreservedCopy(source: string, destinationDirectory: string): Promise<boolean> {
  const destination = path.join(destinationDirectory, path.basename(source));
  const destinationMetadata = await entryIfPresent(destination);
  if (!destinationMetadata) return false;
  if (source === destination) {
    if (isRaw(source)) await assertNoRawDownloadMarks(destination);
    return true;
  }
  const sourceMetadata = await lstat(source);
  if (!sourceMetadata.isFile()) throw new Error("원본이 안전한 파일이 아닙니다.");
  await verifyExistingCopy(source, await readFileAttributeSnapshot(source), sourceMetadata, destination, destinationMetadata, true);
  return true;
}

type CopySourceSnapshot = { source: string; metadata: Stats };
type VerifiedMoveCopy = CopySourceSnapshot & { destination: string; destinationMetadata: Stats };
export type VerifiedMoveCopies = {
  original: VerifiedMoveCopy;
  companion: VerifiedMoveCopy | null;
  destinationDirectory: string;
};

/** Recheck the exact versions that passed the strict copy verification. */
export async function assertVerifiedMoveCopies({ original, companion, destinationDirectory }: VerifiedMoveCopies) {
  const canonical = await realpath(destinationDirectory);
  if (canonical.normalize("NFC") !== destinationDirectory.normalize("NFC")) {
    throw new Error("결과 폴더의 위치가 바뀌었습니다.");
  }
  const sources = companion ? [original, companion] : [original];
  await Promise.all(sources.map(async ({ source, metadata, destination, destinationMetadata }) => {
    if (source === destination || path.dirname(destination).normalize("NFC") !== canonical.normalize("NFC")) {
      throw new Error("검증한 결과 파일 위치가 일치하지 않습니다.");
    }
    await Promise.all([assertUnchanged(source, metadata), assertUnchanged(destination, destinationMetadata)]);
  }));
}

/** The RAW and its companion must both still match the verified copies before removing the RAW. */
export async function removeSourceAfterVerifiedCopies(
  copies: VerifiedMoveCopies,
  shouldCancel?: () => Promise<boolean>,
): Promise<boolean> {
  if (await shouldCancel?.()) return false;
  await assertVerifiedMoveCopies(copies);
  try {
    await unlink(copies.original.source);
  } catch (error) {
    throw new Error("결과 파일은 검증했지만 원본 RAW를 제거하지 못했습니다. 두 위치를 확인해 주세요.", { cause: error });
  }
  return true;
}

type PreservedFileOperationInput = {
  source: string;
  destinationDirectory: string;
  destinationName?: string;
  rejectExisting?: boolean;
  move: boolean;
  strictAttributes?: boolean;
  verifyContents?: boolean;
};

function matchesRenamedCopy(published: Stats, verified: Stats) {
  // The rename updates ctime. Match the inode and content-related metadata across publication.
  return verified.ino !== 0 && published.dev === verified.dev && published.ino === verified.ino
    && published.size === verified.size && published.mtimeMs === verified.mtimeMs && published.mode === verified.mode;
}

async function preserveFile(input: PreservedFileOperationInput, expectedSource?: Stats): Promise<PreservedOperationResult & { verification?: VerifiedMoveCopy }> {
  const strict = input.strictAttributes === true;
  const sourceMetadata = await lstat(input.source);
  if (sourceMetadata.isSymbolicLink() || !sourceMetadata.isFile()) throw new Error("원본이 안전한 파일이 아닙니다.");
  if (expectedSource && !isSameFile(sourceMetadata, expectedSource)) throw new Error("복사 준비 중 원본이 변경되었습니다");
  const source = await realpath(input.source);
  const destinationDirectory = await realpath(input.destinationDirectory);
  const name = input.destinationName ?? path.basename(source);
  if (!name || name === "." || name === ".." || /[/\\\0]/u.test(name)) throw new Error("대상 파일 이름이 올바르지 않습니다.");
  const destination = path.join(destinationDirectory, name);
  if ((input.rejectExisting || expectedSource) && source === destination) throw new Error(DESTINATION_CONFLICT);
  if (source === destination) {
    if (isRaw(source)) await assertNoRawDownloadMarks(destination);
    return { source, destination, attributeVerified: true, moved: input.move, alreadyExisted: true, warnings: [] };
  }
  const verified = (destinationMetadata: Stats): VerifiedMoveCopy => ({ source, metadata: sourceMetadata, destination, destinationMetadata });
  const sourceSnapshot = await readFileAttributeSnapshot(source);
  const existingDestination = await entryIfPresent(destination);
  if (existingDestination) {
    if (input.rejectExisting) throw new Error(DESTINATION_CONFLICT);
    const warnings = await verifyExistingCopy(
      source, sourceSnapshot, sourceMetadata, destination, existingDestination, strict,
    );
    if (input.move) await unlink(source);
    return { source, destination, attributeVerified: true, moved: input.move, alreadyExisted: true, warnings,
      ...(expectedSource ? { verification: verified(existingDestination) } : {}) };
  }

  const destinationDirectoryMetadata = await stat(destinationDirectory);
  const sameVolume = Number(sourceMetadata.dev) === Number(destinationDirectoryMetadata.dev);

  if (input.move && sameVolume) {
    await assertUnchanged(source, sourceMetadata);
    await renameIntoFreePath(source, destination);
    const moved = await lstat(destination);
    try {
      const checked = verifyFileAttributeSnapshot(sourceSnapshot, await readFileAttributeSnapshot(destination), false, isRaw(source));
      if (!checked.ok) throw new Error(`속성 확인 실패: ${checked.reasons.join(", ")}`);
      return { source, destination, attributeVerified: true, moved: true, alreadyExisted: false, warnings: checked.warnings };
    } catch (error) {
      try {
        await assertUnchanged(destination, moved);
        await renameIntoFreePath(destination, source);
      } catch {
        throw new Error(`이동 후 오류로 원래 위치를 복구하지 못했습니다. 결과 위치를 확인해 주세요. ${destination}`, { cause: error });
      }
      throw error;
    }
  }

  const contentVerifiedWarnings = new Map<string, string>();
  if (!strict && !input.move) contentVerifiedWarnings.set(CREATION_TIME_MISMATCH, "생성일 차이 · 파일 내용 SHA-256 일치");
  const temporary = path.join(destinationDirectory, `.olivia-copy-${randomUUID()}-${path.basename(source)}`);
  let published: Stats | undefined;
  let canRemovePublished = false;
  try {
    await execFileAsync("/usr/bin/ditto", [source, temporary], { maxBuffer: 4 * 1024 * 1024 });
    // 일부 SMB/NAS 서버는 ditto가 보존한 mtime을 파일 생성 시각으로 다시 쓴다.
    // 원본은 건드리지 않고 복사본의 수정일만 원본과 재동기화한다.
    // 수정일이 이미 같으면 건너뛴다. 생성일이 수정일보다 늦은 파일은 touch가 생성일까지 수정일로 덮어쓴다.
    if ((await lstat(temporary)).mtimeMs !== sourceMetadata.mtimeMs) {
      await execFileAsync("/usr/bin/touch", ["-r", source, temporary], { maxBuffer: 4 * 1024 * 1024 });
    }
    // 되돌리지 못하는 저장소는 바로 아래 속성 확인에서 그대로 멈춘다.
    if (Math.trunc((await lstat(temporary)).birthtimeMs / 1000) !== sourceSnapshot.birthtimeSeconds) {
      await restoreCreationTime(temporary, sourceMetadata.birthtimeMs).catch(() => undefined);
    }
    const checked = await verifyCopiedFile(source, sourceSnapshot, temporary, contentVerifiedWarnings, false, strict);
    const temporaryVersion = await lstat(temporary);
    if (strict) {
      if (!await sameContents(source, temporary)) throw new Error("복사본 SHA-256 불일치");
      if (((await lstat(temporary)).mode & 0o777) !== (sourceMetadata.mode & 0o777)) throw new Error("복사본 권한 불일치");
      await assertUnchanged(temporary, temporaryVersion);
    }
    await assertUnchanged(source, sourceMetadata);
    let publication: CopyPublication = { kind: "renamed" };
    if (input.move) await renameIntoFreePath(temporary, destination);
    else publication = await publishCopy(temporary, destination, temporaryVersion);
    published = await lstat(destination);
    if (!published.isFile()) throw new Error("대상 항목이 안전한 파일이 아닙니다");
    canRemovePublished = publication.kind !== "uncertain" && (publication.kind === "copied"
      ? publication.metadata.ino !== 0 && isSameFile(published, publication.metadata)
      : matchesRenamedCopy(published, temporaryVersion));
    if (publication.kind === "copied" && !isSameFile(published, publication.metadata)) {
      throw new Error(DESTINATION_CONFLICT);
    }
    const verifyFinal = publication.kind !== "renamed" || input.verifyContents === true;
    if (verifyFinal) {
      if (!await sameContents(source, destination)) throw new Error("복사본 SHA-256 불일치");
      await Promise.all([assertUnchanged(source, sourceMetadata), assertUnchanged(destination, published)]);
      if (strict && (published.mode & 0o777) !== (sourceMetadata.mode & 0o777)) throw new Error("복사본 권한 불일치");
    }
    const finalCheck = await verifyCopiedFile(source, sourceSnapshot, destination, contentVerifiedWarnings, verifyFinal || strict || checked.bytesAlreadyVerified, strict);
    if (publication.kind === "linked" || publication.kind === "copied") {
      await unlink(temporary);
      // Removing a temporary hard link changes ctime on the published inode.
      published = await lstat(destination);
    }
    if (expectedSource) {
      if (!published.isFile() || (published.mode & 0o777) !== (sourceMetadata.mode & 0o777)) throw new Error("복사본 권한 불일치");
      if (!matchesRenamedCopy(published, temporaryVersion) && !await sameContents(source, destination)) {
        throw new Error("복사본 SHA-256 불일치");
      }
      await Promise.all([assertUnchanged(source, sourceMetadata), assertUnchanged(destination, published)]);
    }
    if (input.move) {
      if (!await sameContents(source, destination)) throw new Error("복사본 SHA-256 불일치");
      await assertUnchanged(source, sourceMetadata);
      await assertUnchanged(destination, published);
      await unlink(source);
    }
    return { source, destination, attributeVerified: true, moved: input.move, alreadyExisted: false, warnings: finalCheck.warnings,
      ...(expectedSource ? { verification: verified(published) } : {}) };
  } catch (error) {
    if (published && canRemovePublished && (!input.move || await fileSystemEntryExists(source))) await removeIfUnchanged(destination, published).catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** ditto로 속성을 보존하고 SMB 오류가 발생해도 기존 대상 파일을 덮어쓰지 않는다. */
export function copyOrMovePreservingMetadata(input: PreservedFileOperationInput): Promise<PreservedOperationResult> {
  return preserveFile(input);
}

export async function prepareVerifiedMoveCopy({ source, metadata, destinationDirectory, allowExisting = false }: CopySourceSnapshot & {
  destinationDirectory: string;
  allowExisting?: boolean;
}): Promise<VerifiedMoveCopy> {
  const copy = await preserveFile({ source, destinationDirectory, move: false, strictAttributes: true, rejectExisting: !allowExisting }, metadata);
  if (!copy.verification) throw new Error("이동 전 복사 검증을 완료하지 못했습니다.");
  return copy.verification;
}
