import { execFile } from "node:child_process";
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { resolvePhotoWorkPath } from "@/lib/person-select/sourceRoots";
import { requireMappedBridgeNasPhotos } from "@/lib/photo-bridge/nasFolderLink";
import { mapBridgeNasPhotos } from "@/lib/photo-bridge/node/nasFolderLink";
import { isDeliveredRoundFolder } from "@/lib/photo-bridge/rawMatchDelivery";
import { writeMatchLog } from "@/lib/selectMatch/node/matchLog";
import { SELECT_MATCH_RAW_EXTENSIONS } from "@/lib/selectMatch/nameParsing";
import { copyOrMovePreservingMetadata } from "@/lib/selectMatch/node/preservedFileOperation";
import {
  assertRawIdentity,
  existingAllowedRoots,
  matchingXmp,
  readCaptureTimeMs,
  resolveDestinationDirectory,
  resolveSourceFile,
  resolveWorkerRootByLocator,
  resolveWorkerRootFromRemoteSelection,
  type RootIdentitySample,
} from "@/lib/selectMatch/node/rawMatchPathResolution";
import type {
  RemoteBridgeRawMatchFailure,
  RemoteBridgeRawMatchPayload,
  RemoteBridgeRawMatchResult,
} from "@/lib/selectMatch/remoteBridgeRawMatchTypes";

const execFileAsync = promisify(execFile);
const MATCH_TOLERANCE_MS = 2_000;

type RawCandidate = {
  absolutePath: string;
  relativePath: string;
  name: string;
  size: number | null;
  captureTimeMs: number | null;
  readError?: string;
};

function fileKey(value: string): string {
  return path.basename(value, path.extname(value)).normalize("NFC").toLocaleLowerCase("en-US");
}

function normalizedSegment(value: string): string {
  return value.normalize("NFC").trim().toLocaleLowerCase("en-US");
}

function shouldSkipDirectory(name: string): boolean {
  const normalized = name.normalize("NFC").toLocaleLowerCase("en-US");
  return normalized.startsWith("jpg")
    || normalized === "selected_raw"
    || isDeliveredRoundFolder(name.normalize("NFC"));
}

async function collectRawCandidates(
  projectRoot: string,
  selectedKeys: ReadonlySet<string>,
): Promise<Map<string, RawCandidate[]>> {
  const result = new Map<string, RawCandidate[]>();
  const visit = async (directory: string, depth: number): Promise<void> => {
    if (depth > 8) return;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const absolutePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!shouldSkipDirectory(entry.name)) await visit(absolutePath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const extension = path.extname(entry.name).slice(1).toLocaleLowerCase("en-US");
      if (!SELECT_MATCH_RAW_EXTENSIONS.has(extension)) continue;
      const key = fileKey(entry.name);
      if (!selectedKeys.has(key)) continue;
      const candidate: RawCandidate = {
        absolutePath,
        relativePath: path.relative(projectRoot, absolutePath),
        name: entry.name,
        size: null,
        captureTimeMs: null,
      };
      try {
        candidate.size = (await stat(absolutePath)).size;
        candidate.captureTimeMs = await readCaptureTimeMs(absolutePath);
      } catch (error) {
        candidate.readError = error instanceof Error ? error.message : "RAW를 읽을 수 없습니다.";
      }
      result.set(key, [...(result.get(key) ?? []), candidate]);
    }
  };
  await visit(projectRoot, 0);
  return result;
}

function chooseCandidate(
  candidates: readonly RawCandidate[],
  jpgCaptureTimeMs: number,
  jpgRelativePath: string,
): RawCandidate | null {
  const matched = candidates.filter((candidate) => candidate.captureTimeMs !== null
    && Math.abs(candidate.captureTimeMs - jpgCaptureTimeMs) <= MATCH_TOLERANCE_MS);
  if (matched.length === 1) return matched[0];
  if (matched.length < 2) return null;
  const first = matched[0];
  const identicalCopies = matched.every((candidate) => candidate.size === first.size
    && candidate.captureTimeMs === first.captureTimeMs);
  if (!identicalCopies) return null;
  const jpgParent = normalizedSegment(path.basename(path.dirname(jpgRelativePath)));
  return matched.find((candidate) => normalizedSegment(path.basename(path.dirname(candidate.relativePath))) === jpgParent)
    ?? matched[0];
}

export async function executeRemoteBridgeRawMatch(
  payload: RemoteBridgeRawMatchPayload,
  options: {
    rootCacheFilePath?: string;
    shouldCancel?: () => Promise<boolean>;
    onProgress?: (progress: { current: number; total: number; message: string }) => void | Promise<void>;
  } = {},
): Promise<RemoteBridgeRawMatchResult> {
  const moveJpgs = payload.moveJpgs !== false;
  const linkedRawPath = !moveJpgs && payload.linkedJpgSourcePath ? payload.projectRoot.relativePath : undefined;
  if (!moveJpgs && payload.linkedJpgSourcePath) {
    requireMappedBridgeNasPhotos(await mapBridgeNasPhotos({
      mode: "map", basePath: payload.linkedJpgSourcePath, childNames: [], photoPaths: payload.selectedJpgs.map((jpg) => jpg.relativePath),
    }));
  }
  const hasExplicitRoot = Boolean(linkedRawPath) || (!moveJpgs && /^root-\d+(?:[\\/]|$)/u.test(payload.projectRoot.relativePath ?? ""));
  const allowedRoots = hasExplicitRoot ? [] : await existingAllowedRoots(process.env);
  if (!hasExplicitRoot && !allowedRoots.length) throw new Error("Mac Studio에서 사진 저장소를 찾지 못했습니다.");
  const samples: RootIdentitySample[] = moveJpgs ? payload.selectedJpgs.slice(0, 2).map((jpg) => ({
    relativePath: jpg.relativePath,
    expectedSize: jpg.size,
    expectedCaptureTimeMs: jpg.captureTimeMs,
  })) : [];
  await options.onProgress?.({ current: 0, total: payload.selectedJpgs.length, message: `${payload.projectRoot.folderName} 촬영 폴더를 찾는 중` });
  const projectRoot = moveJpgs
    ? await resolveWorkerRootByLocator(
      payload.projectRoot,
      allowedRoots,
      "촬영 폴더",
      samples,
      { cacheFilePath: options.rootCacheFilePath },
    )
    : linkedRawPath ? (await resolvePhotoWorkPath(linkedRawPath)).canonicalPath
      : await resolveWorkerRootFromRemoteSelection(payload.projectRoot, allowedRoots, "RAW 폴더");
  if (moveJpgs) {
    if (!payload.currentJpgDirectory) throw new Error("JPG 기준 폴더 경로가 없습니다.");
    const jpgDirectory = await realpath(path.resolve(projectRoot, payload.currentJpgDirectory));
    const jpgDirectoryMetadata = await lstat(jpgDirectory);
    if (jpgDirectoryMetadata.isSymbolicLink() || !jpgDirectoryMetadata.isDirectory()) {
      throw new Error(`JPG 폴더를 찾지 못했습니다: ${payload.currentJpgDirectory}`);
    }
  }

  await options.onProgress?.({ current: 0, total: payload.selectedJpgs.length, message: "파일명과 촬영시각으로 RAW를 확인하는 중" });
  const selectedKeys = new Set(payload.selectedJpgs.map((jpg) => fileKey(jpg.name)));
  const candidatesByKey = await collectRawCandidates(projectRoot, selectedKeys);
  const outputDir = await resolveDestinationDirectory(projectRoot, "Selected_RAW", "RAW 결과 폴더");
  const deliveredDir = moveJpgs
    ? await resolveDestinationDirectory(
      projectRoot,
      path.join(payload.currentJpgDirectory ?? "", payload.deliveredFolderName ?? ""),
      "JPG 보정본 폴더",
    )
    : "";
  const failures: RemoteBridgeRawMatchFailure[] = [];
  const warnings: NonNullable<RemoteBridgeRawMatchResult["warnings"]> = [];
  const logRows: string[][] = [];
  let confirmed = 0;
  let copied = 0;
  let alreadyCopied = 0;
  let jpgMoved = 0;
  let xmpMoved = 0;
  let needsReview = 0;

  for (let index = 0; index < payload.selectedJpgs.length; index += 1) {
    if (await options.shouldCancel?.()) break;
    const jpg = payload.selectedJpgs[index];
    await options.onProgress?.({ current: index, total: payload.selectedJpgs.length, message: `${jpg.name} RAW 매칭 중` });
    const rawCandidates = candidatesByKey.get(fileKey(jpg.name)) ?? [];
    const raw = jpg.captureTimeMs === null
      ? !moveJpgs && rawCandidates.length === 1 ? rawCandidates[0] : null
      : chooseCandidate(rawCandidates, jpg.captureTimeMs, jpg.relativePath);
    const log = [
      jpg.name,
      jpg.relativePath,
      jpg.captureTimeMs === null ? "" : new Date(jpg.captureTimeMs).toISOString(),
      raw?.relativePath ?? "",
      raw?.captureTimeMs == null ? "" : new Date(raw.captureTimeMs).toISOString(),
    ];
    if (!raw) {
      needsReview += 1;
      const hasTimedCandidate = rawCandidates.some((candidate) => candidate.captureTimeMs !== null);
      const error = rawCandidates.length === 0
        ? "같은 파일명의 RAW 없음"
        : jpg.captureTimeMs === null
          ? moveJpgs ? "JPG 촬영시각 없음" : "JPG 촬영시각 없음 · 같은 파일명의 RAW 후보 여러 개"
          : !hasTimedCandidate
            ? "RAW 촬영시각 없음"
            : rawCandidates.length > 1 ? "촬영시각이 맞는 RAW 후보 여러 개" : "촬영시각 불일치";
      failures.push({ stage: "match", fileName: jpg.name, error });
      logRows.push([...log, "실패", "-", error]);
      continue;
    }
    confirmed += 1;
    try {
      if (raw.readError) throw new Error(raw.readError);
      const rawOperation = await copyOrMovePreservingMetadata({
        source: raw.absolutePath,
        destinationDirectory: outputDir,
        move: false,
        keepAddedQuarantine: !moveJpgs,
      });
      if (rawOperation.alreadyExisted) alreadyCopied += 1;
      else copied += 1;
      const warning = jpg.captureTimeMs === null ? "촬영시각 없이 파일명으로 확정" : "";
      if (warning) warnings.push({ fileName: jpg.name, warning });
      const details = [...rawOperation.warnings, warning].filter(Boolean).join(" · ");
      logRows.push([...log, rawOperation.alreadyExisted ? "이미 복사됨" : "복사 완료", "통과", details]);
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : "RAW 복사 실패";
      failures.push({ stage: "raw_copy", fileName: jpg.name, error });
      logRows.push([...log, "실패", "실패", error]);
      continue;
    }

    if (moveJpgs) {
      let xmpPath: string | null = null;
      try {
        const jpgSource = await resolveSourceFile(projectRoot, jpg.relativePath, "JPG 원본");
        await assertRawIdentity(jpgSource, jpg.size, jpg.captureTimeMs);
        xmpPath = await matchingXmp(jpgSource);
        const operation = await copyOrMovePreservingMetadata({ source: jpgSource, destinationDirectory: deliveredDir, move: true });
        if (!operation.alreadyExisted) jpgMoved += 1;
      } catch (error) {
        failures.push({ stage: "jpg_move", fileName: jpg.name, error: error instanceof Error ? error.message : "JPG 이동 실패" });
        continue;
      }
      if (xmpPath) {
        try {
          const operation = await copyOrMovePreservingMetadata({ source: xmpPath, destinationDirectory: deliveredDir, move: true });
          if (!operation.alreadyExisted) xmpMoved += 1;
        } catch (error) {
          failures.push({ stage: "xmp_move", fileName: path.basename(xmpPath), error: error instanceof Error ? error.message : "XMP 이동 실패" });
        }
      }
    }
    await options.onProgress?.({ current: index + 1, total: payload.selectedJpgs.length, message: `${index + 1}/${payload.selectedJpgs.length}장 처리` });
  }

  if (!moveJpgs) await writeMatchLog(path.join(outputDir, "_match_log.csv"), logRows, "상세");
  if (confirmed === 0 && moveJpgs) {
    const details = failures.slice(0, 5).map((failure) => `${failure.fileName}: ${failure.error}`).join(" · ");
    throw new Error(details ? `확정된 RAW가 없습니다. ${details}` : "확정된 RAW가 없습니다.");
  }
  if (payload.openOutput && copied + alreadyCopied > 0 && process.platform === "darwin") {
    await execFileAsync("/usr/bin/open", [outputDir]).catch(() => undefined);
  }
  return {
    ok: true,
    status: "PHOTO_BRIDGE_RAW_MATCH_COMPLETED",
    selected: payload.selectedJpgs.length,
    confirmed,
    copied,
    alreadyCopied,
    jpgMoved,
    xmpMoved,
    needsReview,
    failed: failures.filter((failure) => failure.stage !== "match").length,
    outputDir,
    deliveredDir,
    failures,
    warnings,
  };
}
