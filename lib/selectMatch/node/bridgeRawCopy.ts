import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { resolvePhotoWorkPath } from "@/lib/person-select/sourceRoots";
import { CAMERA_JPG_EXTENSIONS, RAW_PHOTO_EXTENSIONS, isHiddenSystemFile } from "@/lib/photo/extensions";
import { isDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";
import {
  BRIDGE_RAW_OUTPUT_FOLDER,
  type BridgeRawCopyIssue,
  type BridgeRawCopyPayload,
  type BridgeRawCopyResult,
  type BridgeRawSearchFile,
  type BridgeRawSearchPayload,
  type CheckedBridgeRawOptions,
} from "@/lib/selectMatch/bridgeRawCopyTypes";
import { resolveBridgeRawSearchDirectory } from "./bridgeRawSearchFolders";
import {
  assertVerifiedMoveCopies,
  checkExistingPreservedCopy,
  copyOrMovePreservingMetadata,
  prepareVerifiedMoveCopy,
  removeSourceAfterVerifiedCopies,
  type VerifiedMoveCopies,
} from "@/lib/selectMatch/node/preservedFileOperation";
import {
  existingAllowedRoots,
  matchingXmp,
  readCaptureTimeMs,
  resolveDestinationDirectory,
  resolveExistingDestinationDirectory,
  resolveSourceFile,
  resolveWorkerRootByLocator,
  safeRelativePath,
} from "@/lib/selectMatch/node/rawMatchPathResolution";

const TIMESTAMP_TOLERANCE_MS = 2_000;
const EXPLICIT_RAW_EXTENSIONS = new Set(["cr2", "cr3", "arw", "nef", "raf", "dng"]);
const execFileAsync = promisify(execFile);

type Options = {
  shouldCancel?: () => Promise<boolean>;
  onProgress?: (progress: { current: number; total: number; message: string }) => void | Promise<void>;
};

type MatchFile = Omit<BridgeRawSearchFile, "captureTimeMs"> & { captureTimeMs?: number | null };
type SearchSource = { jpg: MatchFile; source?: string; parent: string; shoot: string };
type Confirmed = {
  jpg: MatchFile;
  raw: string;
  sidecar: string | null;
};

type Transfer = Confirmed & {
  moveSnapshot?: { raw: Stats; sidecar: Stats | null };
};

function inside(root: string, candidate: string) {
  const relative = path.relative(root.normalize("NFC"), candidate.normalize("NFC"));
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function normalized(name: string) {
  return name.normalize("NFC").toLowerCase();
}

function fileKey(name: string) {
  return normalized(path.basename(name, path.extname(name)));
}

function commonDirectory(left: string, right: string) {
  while (!inside(left, right)) left = path.dirname(left);
  return left;
}

function legacyShootFolder(jpgDirectory: string, searchParent: string, boundary: string) {
  for (let dir = jpgDirectory; inside(boundary, dir) && dir !== boundary; dir = path.dirname(dir)) {
    if (normalized(path.basename(dir)) === "jpg전체") return path.dirname(dir);
    if (dir !== jpgDirectory && /^\d{4,8}(?:[_ -]|$)/u.test(path.basename(dir))) return dir;
  }
  const nextParent = path.dirname(searchParent);
  return inside(boundary, nextParent) && nextParent !== boundary ? nextParent : searchParent;
}

async function resolveScope(payload: BridgeRawCopyPayload) {
  if (payload.sourceKind === "nas") {
    const { canonicalPath, rootPath } = await resolvePhotoWorkPath(payload.jpgRoot.relativePath ?? "");
    return { jpgRoot: canonicalPath, boundary: rootPath };
  }
  const roots = await existingAllowedRoots(process.env);
  if (!roots.length) throw new Error("이 Mac의 사진 저장소 경로를 찾지 못했습니다.");
  const samples = payload.selectedJpgs.slice(0, 2).map((jpg) => ({
    relativePath: jpg.relativePath,
    expectedSize: jpg.size,
    expectedCaptureTimeMs: jpg.captureTimeMs,
  }));
  const jpgRoot = await resolveWorkerRootByLocator(payload.jpgRoot, roots, "선택한 JPG 폴더", samples, { requirePathHint: true });
  const root = roots.filter((value) => inside(value, jpgRoot)).sort((a, b) => b.length - a.length)[0];
  if (!root) throw new Error("선택한 JPG 폴더가 확인된 저장소 밖에 있습니다.");
  const mountName = path.relative(root, jpgRoot).split(path.sep)[0];
  const boundary = root === "/Volumes" && mountName ? path.join(root, mountName) : root;
  return { jpgRoot, boundary };
}

async function indexRawNames(
  directory: string, keys: ReadonlySet<string>, recursive: boolean,
  shouldCancel?: Options["shouldCancel"], outputPath?: string, explicit = false,
) {
  const matches = new Map<string, string[]>();
  const pending = [directory];
  const extensions = explicit ? EXPLICIT_RAW_EXTENSIONS : RAW_PHOTO_EXTENSIONS;
  while (pending.length) {
    if (await shouldCancel?.()) break;
    const current = pending.pop()!;
    if (outputPath && inside(outputPath, current)) continue;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (isHiddenSystemFile(entry.name) || entry.isSymbolicLink()) continue;
      const absolutePath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        const name = normalized(entry.name);
        const excluded = explicit ? name.startsWith("selected_raw")
          : name === normalized(BRIDGE_RAW_OUTPUT_FOLDER) || isDeliveredRoundFolder(entry.name);
        if (recursive && !excluded) pending.push(absolutePath);
        continue;
      }
      if (!entry.isFile() || !extensions.has(path.extname(entry.name).slice(1).toLowerCase())) continue;
      const key = fileKey(entry.name);
      if (!keys.has(key)) continue;
      const previouslyFound = matches.get(key);
      if (previouslyFound) previouslyFound.push(absolutePath);
      else matches.set(key, [absolutePath]);
    }
  }
  return matches;
}

async function findRawSidecar(rawFile: string) {
  const sidecar = await matchingXmp(rawFile);
  if (sidecar) return sidecar;
  const dir = path.dirname(rawFile);
  const qualifiedName = normalized(`${path.basename(rawFile)}.xmp`);
  const candidates = (await readdir(dir, { withFileTypes: true })).filter((entry) => normalized(entry.name) === qualifiedName);
  if (candidates.length > 1 || (candidates[0] && !candidates[0].isFile())) throw new Error("RAW의 XMP 파일을 하나로 확인할 수 없습니다.");
  return candidates[0] ? path.join(dir, candidates[0].name) : null;
}

function rawFileIdentity(file: string, { size, mtimeMs, ctimeMs, ino, dev }: Stats) {
  return [file, size, mtimeMs, ctimeMs, ino, dev];
}

function duplicateJpgTime(search: BridgeRawSearchPayload | null) {
  let referenceFolder: Promise<string | null> | undefined;
  return async (jpg: MatchFile): Promise<number | null> => {
    if (typeof jpg.captureTimeMs === "number") return jpg.captureTimeMs;
    if (search?.sourceKind !== "nas" || !search.jpgFolder || !jpg.relativePath) return null;
    referenceFolder ??= resolvePhotoWorkPath(search.jpgFolder).then(({ canonicalPath }) => canonicalPath).catch(() => null);
    const root = await referenceFolder;
    if (!root) return null;
    const jpeg = await resolveSourceFile(root, jpg.relativePath, "참고 JPG").catch(() => null);
    if (!jpeg || !CAMERA_JPG_EXTENSIONS.has(path.extname(jpeg).slice(1).toLowerCase()) || fileKey(jpeg) !== normalized(jpg.name)) return null;
    return readCaptureTimeMs(jpeg).catch(() => null);
  };
}

async function matchDuplicateByTime(directory: string, candidates: string[], timestamp: number | null) {
  if (timestamp === null) return candidates;
  const matches: string[] = [];
  for (const candidate of candidates) {
    const raw = await resolveSourceFile(directory, path.relative(directory, candidate), "RAW 원본").catch(() => null);
    const time = raw ? await readCaptureTimeMs(raw).catch(() => null) : null;
    if (time !== null && Math.abs(time - timestamp) <= TIMESTAMP_TOLERANCE_MS) matches.push(candidate);
    if (matches.length > 1) return candidates;
  }
  return matches.length === 1 ? matches : candidates;
}

export async function executeBridgeRawCopy(
  payload: BridgeRawCopyPayload | BridgeRawSearchPayload,
  options: Options = {},
  checked?: CheckedBridgeRawOptions,
): Promise<BridgeRawCopyResult> {
  const search = "rawSearch" in payload ? payload : null;
  const selectedJpgs: MatchFile[] = "rawSearch" in payload ? payload.files : payload.selectedJpgs;
  const keyFor = search ? normalized : fileKey;
  const moving = checked?.mode === "move";
  const issues: BridgeRawCopyIssue[] = [];
  const result: BridgeRawCopyResult = {
    ok: true, selected: selectedJpgs.length, copied: 0, alreadyCopied: 0,
    missing: 0, duplicates: 0, failed: 0, issues, outputDir: null,
    ...(moving && { moved: 0 }),
  };
  const report = (jpg: typeof selectedJpgs[number], kind: BridgeRawCopyIssue["kind"], detail: string) => {
    issues.push({ kind, fileName: jpg.name, relativePath: jpg.relativePath ?? jpg.name, detail });
    if (kind === "missing") result.missing += 1;
    if (kind === "duplicate") result.duplicates += 1;
    if (kind === "error") result.failed += 1;
  };
  const refreshProgress = (current: number, message: string) => options.onProgress?.({ current, total: selectedJpgs.length, message: message.slice(0, 500) });
  await refreshProgress(0, "rawSearch" in payload ? "지정한 RAW 폴더를 확인하는 중" : "선택한 사진 폴더를 찾는 중");
  const keys = new Set(selectedJpgs.map((jpg) => keyFor(jpg.name)));
  const sources: SearchSource[] = [];
  if ("rawSearch" in payload) {
    const directory = await resolveBridgeRawSearchDirectory(payload.rawSearch.path);
    for (const jpg of payload.files) sources.push({ jpg, parent: directory, shoot: directory });
  } else {
    const { jpgRoot, boundary } = await resolveScope(payload);
    const seenJpgs = new Set<string>();
    for (const jpg of payload.selectedJpgs) {
      if (await options.shouldCancel?.()) return result;
      try {
        const source = await resolveSourceFile(jpgRoot, jpg.relativePath, "선택 JPG");
        if (seenJpgs.has(source)) throw new Error("같은 JPG가 두 번 선택되었습니다.");
        seenJpgs.add(source);
        if (!CAMERA_JPG_EXTENSIONS.has(path.extname(source).slice(1).toLowerCase()) || normalized(path.basename(source)) !== normalized(jpg.name)) {
          throw new Error("선택한 JPG와 원본 파일명이 일치하지 않습니다.");
        }
        if ((await stat(source)).size !== jpg.size) throw new Error("선택한 JPG의 파일 크기가 달라졌습니다.");
        const jpgDirectory = path.dirname(source);
        const parent = path.dirname(jpgDirectory);
        const searchRoot = inside(boundary, parent) ? parent : boundary;
        const shoot = legacyShootFolder(jpgDirectory, searchRoot, boundary);
        sources.push({ jpg, source, parent: searchRoot, shoot });
      } catch (error) {
        report(jpg, "error", error instanceof Error ? error.message : "JPG를 확인하지 못했습니다.");
      }
    }
  }

  if (!sources.length) {
    if (checked?.mode === "preview") result.preview = { found: 0, movable: 0, key: "" };
    else if (checked) throw new Error("선택한 JPG를 다시 확인해 주세요. 미리 확인한 뒤 파일이 바뀌었습니다.");
    return result;
  }
  const outputRoot = sources.map(({ shoot }) => shoot).reduce(commonDirectory);
  const outputFolder = checked ? safeRelativePath(checked.outputFolder, "RAW 결과 폴더") : BRIDGE_RAW_OUTPUT_FOLDER;
  if (search && outputFolder.includes(path.sep)) throw new Error("RAW 결과 폴더는 이름만 입력해 주세요.");
  const outputPath = checked || search ? path.join(outputRoot, outputFolder) : undefined;
  if (outputPath && sources.some(({ source }) => source && inside(outputPath, source))) {
    throw new Error("선택한 JPG가 들어 있는 폴더는 RAW 결과 폴더로 지정할 수 없습니다.");
  }
  const directListings = new Map<string, ReturnType<typeof indexRawNames>>();
  const recursiveListings = new Map<string, ReturnType<typeof indexRawNames>>();
  const candidatesIn = (root: string, recursive: boolean) => {
    const cache = recursive ? recursiveListings : directListings;
    let listing = cache.get(root);
    if (!listing) {
      listing = indexRawNames(root, keys, recursive, options.shouldCancel, outputPath, Boolean(search));
      cache.set(root, listing);
    }
    return listing;
  };

  const confirmed: Confirmed[] = [];
  const confirmedRawPaths = new Map<string, Set<string>>();
  const readDuplicateTime = duplicateJpgTime(search);
  for (const { jpg, source, parent, shoot } of sources) {
    if (await options.shouldCancel?.()) return result;
    await refreshProgress(0, `${jpg.name} RAW를 확인하는 중`);
    try {
      const key = keyFor(jpg.name);
      const preferred = search ? undefined : (await candidatesIn(parent, false)).get(key);
      let matches = preferred?.length ? preferred : (await candidatesIn(shoot, search?.rawSearch.includeSubfolders ?? true)).get(key) ?? [];
      if (await options.shouldCancel?.()) return result;
      if (search && matches.length > 1) matches = await matchDuplicateByTime(shoot, matches, await readDuplicateTime(jpg));
      if (matches.length > 1) {
        report(jpg, "duplicate", matches.map((raw) => path.relative(shoot, raw)).sort().join(" · "));
        continue;
      }
      if (!matches.length) {
        report(jpg, "missing", "같은 이름의 RAW 없음");
        continue;
      }
      const raw = await resolveSourceFile(shoot, path.relative(shoot, matches[0]), "RAW 원본");
      if (source) {
        const [jpgTime, rawTime] = await Promise.all([readCaptureTimeMs(source), readCaptureTimeMs(raw)]);
        if (jpg.captureTimeMs != null && (jpgTime === null || Math.abs(jpgTime - jpg.captureTimeMs) > TIMESTAMP_TOLERANCE_MS)) {
          throw new Error("선택한 JPG의 촬영시각이 달라졌습니다.");
        }
        if (jpgTime === null || rawTime === null || Math.abs(jpgTime - rawTime) > TIMESTAMP_TOLERANCE_MS) {
          report(jpg, "missing", jpgTime === null || rawTime === null ? "촬영시각을 확인할 수 없음" : "촬영시각 불일치");
          continue;
        }
      }
      const sidecar = await findRawSidecar(raw);
      const paths = confirmedRawPaths.get(key) ?? new Set<string>();
      paths.add(raw);
      confirmedRawPaths.set(key, paths);
      confirmed.push({ jpg, raw, sidecar });
    } catch (error) {
      report(jpg, "error", error instanceof Error ? error.message : "RAW를 확인하지 못했습니다.");
    }
  }

  const eligible: Confirmed[] = [];
  for (const candidate of confirmed) {
    const { jpg } = candidate;
    const paths = confirmedRawPaths.get(keyFor(jpg.name))!;
    if (paths.size > 1) {
      report(jpg, "duplicate", [...paths].map((candidate) => path.relative(outputRoot, candidate)).sort().join(" · "));
      continue;
    }
    eligible.push(candidate);
  }

  let transferPlan: Transfer[] = eligible;
  if (checked) {
    const existing = await resolveExistingDestinationDirectory(outputRoot, outputFolder, "RAW 결과 폴더");
    const planHash = createHash("sha256").update(outputPath!.normalize("NFC"));
    if (search) planHash.update(JSON.stringify([search.sourceKind, search.rawSearch, search.files, search.jpgFolder]));
    const copyPlan: Confirmed[] = [];
    const movePlan = new Map<string, Transfer>();
    const files: NonNullable<NonNullable<BridgeRawCopyResult["preview"]>["files"]> = [];
    let alreadyCopied = 0;
    let found = 0;
    for (const [index, candidate] of eligible.entries()) {
      if (await options.shouldCancel?.()) return result;
      const { jpg, raw, sidecar } = candidate;
      await refreshProgress(checked.mode === "preview" ? selectedJpgs.length - eligible.length + index : 0, jpg.name + " RAW와 결과 폴더를 확인하는 중");
      try {
        const already = existing !== null && await checkExistingPreservedCopy(raw, existing);
        const sidecarExists = existing !== null && sidecar !== null && await checkExistingPreservedCopy(sidecar, existing);
        const [rawMetadata, sidecarMetadata] = await Promise.all([lstat(raw), sidecar ? lstat(sidecar) : null]);
        if (!rawMetadata.isFile() || (sidecarMetadata && !sidecarMetadata.isFile())) {
          throw new Error("원본이 안전한 파일이 아닙니다.");
        }
        const identities = [rawFileIdentity(raw, rawMetadata), sidecar && sidecarMetadata ? rawFileIdentity(sidecar, sidecarMetadata) : null];
        planHash.update(JSON.stringify([jpg.relativePath, identities, already, sidecarExists]));
        if (search && checked.mode === "preview") files.push({ fileName: path.basename(raw), relativePath: path.relative(outputRoot, raw), alreadyCopied: already });
        copyPlan.push(candidate);
        if (already) alreadyCopied += 1;
        else {
          found += 1;
          if (!movePlan.has(raw)) movePlan.set(raw, { ...candidate, moveSnapshot: { raw: rawMetadata, sidecar: sidecarMetadata } });
        }
      } catch (error) {
        report(jpg, "error", error instanceof Error ? error.message : "결과 폴더를 확인하지 못했습니다.");
      }
    }
    const key = planHash.update(JSON.stringify(issues)).digest("hex");
    if (checked.mode === "preview") {
      await refreshProgress(selectedJpgs.length, "RAW 매칭 미리 확인 완료");
      return {
        ...result, alreadyCopied, outputDir: outputPath!,
        preview: {
          found, movable: movePlan.size, key,
          ...(search ? { files } : {
            parentFolders: [...new Set(sources.map(({ parent }) => parent))],
            shootFolders: [...new Set(sources.map(({ shoot }) => shoot))],
          }),
        },
      };
    }
    if (key !== checked.previewKey) throw new Error("미리 확인한 뒤 파일이나 결과 위치가 바뀌었습니다. 미리 확인을 다시 눌러 주세요.");
    transferPlan = moving ? [...movePlan.values()] : copyPlan;
    if (moving) result.alreadyCopied = alreadyCopied;
  }

  const verb = moving ? "이동" : "복사";
  const preparedMoves: Array<{ jpg: MatchFile; copies: VerifiedMoveCopies }> = [];
  for (const [index, { jpg, raw, sidecar, moveSnapshot }] of transferPlan.entries()) {
    if (await options.shouldCancel?.()) break;
    await refreshProgress(selectedJpgs.length - transferPlan.length + index, moving
      ? `${jpg.name} RAW를 이동하는 중 · 복사·검증 ${index + 1}/${transferPlan.length}` : `${jpg.name} RAW를 복사하는 중`);
    try {
      const output = result.outputDir ?? await resolveDestinationDirectory(outputRoot, outputFolder, "RAW 결과 폴더");
      result.outputDir = output;
      if (moveSnapshot) {
        const original = await prepareVerifiedMoveCopy({ source: raw, metadata: moveSnapshot.raw, destinationDirectory: output });
        const companion = sidecar && moveSnapshot.sidecar
          ? await prepareVerifiedMoveCopy({ source: sidecar, metadata: moveSnapshot.sidecar, destinationDirectory: output, allowExisting: true })
          : null;
        preparedMoves.push({ jpg, copies: { original, companion, destinationDirectory: output } });
        continue;
      }
      const copied = await copyOrMovePreservingMetadata({ source: raw, destinationDirectory: output, move: false, strictAttributes: true });
      if (copied.alreadyExisted) result.alreadyCopied += 1;
      else result.copied += 1;
      if (sidecar) await copyOrMovePreservingMetadata({ source: sidecar, destinationDirectory: output, move: false, strictAttributes: true });
    } catch (error) {
      report(jpg, "error", error instanceof Error ? error.message : `RAW를 ${verb}하지 못했습니다.`);
      if (moving) break;
    }
  }
  if (moving && preparedMoves.length && preparedMoves.length === transferPlan.length) {
    await refreshProgress(selectedJpgs.length, "RAW 전체 복사·검증 완료 · 원본 삭제 전 확인 중");
    for (const { jpg, copies } of preparedMoves) {
      if (await options.shouldCancel?.()) return result;
      try {
        await assertVerifiedMoveCopies(copies);
      } catch (error) {
        report(jpg, "error", error instanceof Error ? error.message : "복사한 RAW의 상태가 바뀌었습니다.");
        return result;
      }
    }
    for (const [index, { jpg, copies }] of preparedMoves.entries()) {
      await refreshProgress(selectedJpgs.length, `검증한 원본 RAW를 삭제하는 중 ${index + 1}/${preparedMoves.length}`);
      try {
        if (!await removeSourceAfterVerifiedCopies(copies, options.shouldCancel)) break;
        result.moved = (result.moved ?? 0) + 1;
      } catch (error) {
        report(jpg, "error", error instanceof Error ? error.message : "검증한 원본 RAW를 삭제하지 못했습니다.");
        break;
      }
    }
  }
  if (!await options.shouldCancel?.()) await refreshProgress(selectedJpgs.length, "RAW 매칭 결과 확인 완료");
  return result;
}

export async function openBridgeRawOutput(outputDir: string) {
  if (process.platform !== "darwin") throw new Error("Finder가 있는 Mac에서 결과 폴더를 열 수 있습니다.");
  if (!path.isAbsolute(outputDir)) throw new Error("확인된 RAW 결과 폴더가 없습니다.");
  const canonical = await realpath(outputDir).catch(() => null);
  if (!canonical || canonical.normalize("NFC") !== outputDir.normalize("NFC") || !(await lstat(canonical)).isDirectory()) {
    throw new Error("RAW 결과 폴더를 찾지 못했습니다. 연결 상태를 확인해 주세요.");
  }
  await execFileAsync("/usr/bin/open", [canonical]);
  return { ok: true };
}
