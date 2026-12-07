import { readdir, stat } from "node:fs/promises";
import path from "node:path";

import { resolvePhotoWorkPath } from "@/lib/person-select/sourceRoots";
import { CAMERA_JPG_EXTENSIONS, RAW_PHOTO_EXTENSIONS, isHiddenSystemFile } from "@/lib/photo/extensions";
import { isDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";
import type { BridgeRawCopyIssue, BridgeRawCopyPayload, BridgeRawCopyResult } from "@/lib/selectMatch/bridgeRawCopyTypes";
import { copyOrMovePreservingMetadata } from "@/lib/selectMatch/node/preservedFileOperation";
import {
  existingAllowedRoots,
  matchingXmp,
  readCaptureTimeMs,
  resolveDestinationDirectory,
  resolveSourceFile,
  resolveWorkerRootByLocator,
} from "@/lib/selectMatch/node/rawMatchPathResolution";

const OUTPUT = "Selected_RAW";
const TIMESTAMP_TOLERANCE_MS = 2_000;

type Options = {
  shouldCancel?: () => Promise<boolean>;
  onProgress?: (progress: { current: number; total: number; message: string }) => void | Promise<void>;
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

function shootFolder(jpgDirectory: string, searchParent: string, boundary: string) {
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

async function indexRawNames(directory: string, keys: ReadonlySet<string>, recursive: boolean, shouldCancel?: Options["shouldCancel"]) {
  const matches = new Map<string, string[]>();
  const pending = [directory];
  while (pending.length) {
    if (await shouldCancel?.()) break;
    const current = pending.pop()!;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (isHiddenSystemFile(entry.name) || entry.isSymbolicLink()) continue;
      const absolutePath = path.join(current, entry.name);
      if (entry.isDirectory() && recursive && normalized(entry.name) !== normalized(OUTPUT) && !isDeliveredRoundFolder(entry.name)) {
        pending.push(absolutePath);
      }
      if (!entry.isFile() || !RAW_PHOTO_EXTENSIONS.has(path.extname(entry.name).slice(1).toLowerCase())) continue;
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

export async function executeBridgeRawCopy(payload: BridgeRawCopyPayload, options: Options = {}): Promise<BridgeRawCopyResult> {
  const { selectedJpgs } = payload;
  const issues: BridgeRawCopyIssue[] = [];
  const result: BridgeRawCopyResult = {
    ok: true, selected: selectedJpgs.length, copied: 0, alreadyCopied: 0,
    missing: 0, duplicates: 0, failed: 0, issues, outputDir: null,
  };
  const report = (jpg: typeof selectedJpgs[number], kind: BridgeRawCopyIssue["kind"], detail: string) => {
    issues.push({ kind, fileName: jpg.name, relativePath: jpg.relativePath, detail });
    if (kind === "missing") result.missing += 1;
    if (kind === "duplicate") result.duplicates += 1;
    if (kind === "error") result.failed += 1;
  };
  const refreshProgress = (current: number, message: string) => options.onProgress?.({ current, total: selectedJpgs.length, message: message.slice(0, 500) });
  await refreshProgress(0, "선택한 사진 폴더를 찾는 중");
  const { jpgRoot, boundary } = await resolveScope(payload);
  const keys = new Set(selectedJpgs.map((jpg) => fileKey(jpg.name)));
  const seenJpgs = new Set<string>();
  const sources: { jpg: typeof selectedJpgs[number]; source: string; parent: string; shoot: string }[] = [];
  for (const jpg of selectedJpgs) {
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
      const shoot = shootFolder(jpgDirectory, searchRoot, boundary);
      sources.push({ jpg, source, parent: searchRoot, shoot });
    } catch (error) {
      report(jpg, "error", error instanceof Error ? error.message : "JPG를 확인하지 못했습니다.");
    }
  }

  if (!sources.length) return result;
  const outputRoot = sources.map(({ shoot }) => shoot).reduce(commonDirectory);
  const directListings = new Map<string, ReturnType<typeof indexRawNames>>();
  const recursiveListings = new Map<string, ReturnType<typeof indexRawNames>>();
  const candidatesIn = (root: string, recursive: boolean) => {
    const cache = recursive ? recursiveListings : directListings;
    let listing = cache.get(root);
    if (!listing) {
      listing = indexRawNames(root, keys, recursive, options.shouldCancel);
      cache.set(root, listing);
    }
    return listing;
  };

  const confirmed: { jpg: typeof selectedJpgs[number]; raw: string; sidecar: string | null }[] = [];
  const confirmedRawPaths = new Map<string, Set<string>>();
  for (const { jpg, source, parent, shoot } of sources) {
    if (await options.shouldCancel?.()) return result;
    await refreshProgress(0, `${jpg.name} RAW를 확인하는 중`);
    try {
      const key = fileKey(jpg.name);
      const preferred = (await candidatesIn(parent, false)).get(key);
      const matches = preferred?.length ? preferred : (await candidatesIn(shoot, true)).get(key) ?? [];
      if (await options.shouldCancel?.()) return result;
      if (matches.length > 1) {
        report(jpg, "duplicate", matches.map((raw) => path.relative(shoot, raw)).join(" · "));
        continue;
      }
      if (!matches.length) {
        report(jpg, "missing", "같은 이름의 RAW 없음");
        continue;
      }
      const raw = await resolveSourceFile(shoot, path.relative(shoot, matches[0]), "RAW 원본");
      const [jpgTime, rawTime] = await Promise.all([readCaptureTimeMs(source), readCaptureTimeMs(raw)]);
      if (jpg.captureTimeMs !== null && (jpgTime === null || Math.abs(jpgTime - jpg.captureTimeMs) > TIMESTAMP_TOLERANCE_MS)) {
        throw new Error("선택한 JPG의 촬영시각이 달라졌습니다.");
      }
      if (jpgTime === null || rawTime === null || Math.abs(jpgTime - rawTime) > TIMESTAMP_TOLERANCE_MS) {
        report(jpg, "missing", jpgTime === null || rawTime === null ? "촬영시각을 확인할 수 없음" : "촬영시각 불일치");
        continue;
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

  for (const [index, { jpg, raw, sidecar }] of confirmed.entries()) {
    if (await options.shouldCancel?.()) break;
    await refreshProgress(selectedJpgs.length - confirmed.length + index, `${jpg.name} RAW를 복사하는 중`);
    const paths = confirmedRawPaths.get(fileKey(jpg.name))!;
    if (paths.size > 1) {
      report(jpg, "duplicate", [...paths].map((candidate) => path.relative(outputRoot, candidate)).join(" · "));
      continue;
    }
    try {
      const output = result.outputDir ?? await resolveDestinationDirectory(outputRoot, OUTPUT, "RAW 결과 폴더");
      result.outputDir = output;
      const copied = await copyOrMovePreservingMetadata({ source: raw, destinationDirectory: output, move: false, strictAttributes: true });
      if (copied.alreadyExisted) result.alreadyCopied += 1;
      else result.copied += 1;
      if (sidecar) await copyOrMovePreservingMetadata({ source: sidecar, destinationDirectory: output, move: false, strictAttributes: true });
    } catch (error) {
      report(jpg, "error", error instanceof Error ? error.message : "RAW를 복사하지 못했습니다.");
    }
  }
  if (!await options.shouldCancel?.()) await refreshProgress(selectedJpgs.length, "RAW 매칭 결과 확인 완료");
  return result;
}
