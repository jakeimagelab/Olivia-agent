import type { BridgeRawCopyIssue, BridgeRawCopyResult, BridgeRawSearchFile } from "./bridgeRawCopyTypes";
import { readRawCaptureTime } from "./captureTimeReader";
import {
  assertLocalMatchCopyUnchanged, copyCheckedLocalMatchFile, indexDestination, indexRawFiles,
  openLocalMatchOutputFolder, previewLocalMatchCopy, sidecarsFor, verifyResultFile, withLocalFileMatchLock,
  type LocalFileMatchAction, type LocalFileMatchProgress, type MatchFile,
} from "./localFileMatch";
import { normalizeRawBasename } from "./rawIndexRules";
import type { RawIndexEntry } from "./rawIndexTypes";

type CopyMatch = { file: BridgeRawSearchFile; assets: MatchFile[] };
type VerifiedMatch = {
  match: CopyMatch;
  copies: Awaited<ReturnType<typeof copyCheckedLocalMatchFile>>[];
};
type ResolveJpgCaptureTime = (relativePath: string) => Promise<number | undefined>;
export type BrowserBridgeRawMatchPlan = {
  rawFolder: FileSystemDirectoryHandle;
  files: readonly BridgeRawSearchFile[];
  includeSubfolders: boolean;
  outputName: string;
  resolveJpgCaptureTime?: ResolveJpgCaptureTime;
  matches: CopyMatch[];
  result: BridgeRawCopyResult;
};

function issue(file: BridgeRawSearchFile, kind: BridgeRawCopyIssue["kind"], detail: string): BridgeRawCopyIssue {
  return { kind, fileName: file.name, relativePath: file.relativePath ?? file.name, detail };
}

async function existingOutput(rawFolder: FileSystemDirectoryHandle, outputName: string) {
  try {
    const output = await rawFolder.getDirectoryHandle(outputName);
    await assertOutputLocation(rawFolder, output, outputName);
    return output;
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotFoundError") return null;
    throw error;
  }
}

async function assertOutputLocation(
  rawFolder: FileSystemDirectoryHandle, output: FileSystemDirectoryHandle, outputName: string,
) {
  const path = await rawFolder.resolve(output);
  if (path?.length !== 1 || normalizeRawBasename(path[0]) !== normalizeRawBasename(outputName)) {
    throw new Error("RAW 폴더 바로 아래에 결과 폴더를 만들어 주세요.");
  }
}

async function matchesByTime(
  candidates: RawIndexEntry[], file: BridgeRawSearchFile, signal: AbortSignal,
  resolveJpgCaptureTime?: ResolveJpgCaptureTime,
) {
  if (candidates.length < 2) return candidates;
  const referenceTime = file.captureTimeMs ?? (file.relativePath && resolveJpgCaptureTime
    ? await resolveJpgCaptureTime(file.relativePath).catch(() => undefined) : undefined);
  if (typeof referenceTime !== "number" || !Number.isFinite(referenceTime)) return candidates;
  const matches = [];
  for (const entry of candidates) {
    signal.throwIfAborted();
    const time = await entry.fileHandle.getFile().then(readRawCaptureTime).catch(() => null);
    if (time && Math.abs(time.timestampMs - referenceTime) <= 2_000) matches.push(entry);
    if (matches.length > 1) return candidates;
  }
  return matches.length === 1 ? matches : candidates;
}

export async function previewBrowserBridgeRawMatch(
  rawFolder: FileSystemDirectoryHandle,
  files: readonly BridgeRawSearchFile[],
  includeSubfolders: boolean,
  outputName: string,
  signal: AbortSignal,
  resolveJpgCaptureTime?: ResolveJpgCaptureTime,
): Promise<{ plan: BrowserBridgeRawMatchPlan; result: BridgeRawCopyResult }> {
  signal.throwIfAborted();
  if (!outputName.trim() || outputName === "." || outputName === ".." || /[/\\\0]/u.test(outputName)) {
    throw new Error("결과 폴더 이름만 입력해 주세요.");
  }
  const output = await existingOutput(rawFolder, outputName);
  const stems = new Set(files.map(({ name }) => normalizeRawBasename(name)));
  const [{ index, sidecars }, destinations] = await Promise.all([
    indexRawFiles({ rawFolder, outputFolder: output }, stems, signal, { includeSubfolders, outputName }),
    output ? indexDestination(output, signal) : Promise.resolve(new Map<string, FileSystemHandle[]>()),
  ]);
  const issues: BridgeRawCopyIssue[] = [];
  const resolutions = new Map<string, { file: BridgeRawSearchFile; raw: RawIndexEntry }[]>();
  for (const file of files) {
    signal.throwIfAborted();
    const stem = normalizeRawBasename(file.name);
    try {
      const candidates = await matchesByTime(index.get(stem) ?? [], file, signal, resolveJpgCaptureTime);
      signal.throwIfAborted();
      if (candidates.length !== 1) {
        issues.push(candidates.length
          ? issue(file, "duplicate", candidates.map(({ relativePath }) => relativePath).sort().join(" · "))
          : issue(file, "missing", "같은 이름의 RAW 없음"));
        continue;
      }
      const group = resolutions.get(stem) ?? [];
      group.push({ file, raw: candidates[0] });
      resolutions.set(stem, group);
    } catch (error) {
      signal.throwIfAborted();
      issues.push(issue(file, "error", error instanceof Error ? error.message : "RAW를 확인하지 못했습니다."));
    }
  }

  const matches: CopyMatch[] = [];
  for (const [stem, group] of resolutions) {
    signal.throwIfAborted();
    const distinctPaths = new Set(group.map(({ raw }) => raw.relativePath));
    if (distinctPaths.size > 1) {
      for (const { file } of group) issues.push(issue(file, "duplicate", Array.from(distinctPaths).sort().join(" · ")));
      continue;
    }
    const [{ file, raw }] = group;
    try {
      const associated = sidecarsFor(sidecars, raw, stem, false);
      if (associated.length > 1) throw new Error("RAW의 XMP 파일을 하나로 확인할 수 없습니다.");
      const assets = [raw];
      if (associated[0]) assets.push({
        dirHandle: raw.dirHandle,
        fileHandle: associated[0],
        relativePath: raw.relativePath.slice(0, raw.relativePath.lastIndexOf("/") + 1) + associated[0].name,
      });
      matches.push({ file, assets: await Promise.all(assets.map((asset) => previewLocalMatchCopy(asset, destinations, signal))) });
    } catch (error) {
      signal.throwIfAborted();
      issues.push(issue(file, "error", error instanceof Error ? error.message : "결과 폴더를 확인하지 못했습니다."));
    }
  }

  const previewFiles = matches.map(({ assets }) => ({
    fileName: assets[0].raw.fileHandle.name,
    relativePath: assets[0].raw.relativePath,
    alreadyCopied: assets.every(({ alreadyPresent }) => alreadyPresent),
  }));
  const alreadyCopied = previewFiles.filter((file) => file.alreadyCopied).length;
  const result: BridgeRawCopyResult = {
    ok: true, selected: files.length, copied: 0, alreadyCopied,
    missing: issues.filter(({ kind }) => kind === "missing").length,
    duplicates: issues.filter(({ kind }) => kind === "duplicate").length,
    failed: issues.filter(({ kind }) => kind === "error").length,
    outputDir: rawFolder.name + "/" + outputName,
    issues,
    preview: { found: matches.length - alreadyCopied, movable: typeof rawFolder.removeEntry === "function" ? matches.length : 0, key: crypto.randomUUID(), files: previewFiles },
  };
  return { plan: { rawFolder, files: [...files], includeSubfolders, outputName, resolveJpgCaptureTime, matches, result }, result };
}

export function executeBrowserBridgeRawMatch(
  plan: BrowserBridgeRawMatchPlan,
  action: LocalFileMatchAction,
  signal: AbortSignal,
  onProgress?: (progress: LocalFileMatchProgress) => void,
): Promise<BridgeRawCopyResult> {
  return withLocalFileMatchLock(signal, async () => {
    const { rawFolder, files, includeSubfolders, outputName, resolveJpgCaptureTime } = plan;
    const { plan: current } = await previewBrowserBridgeRawMatch(rawFolder, files, includeSubfolders, outputName, signal, resolveJpgCaptureTime);
    const needsPreview = "RAW 검색 결과가 바뀌었습니다. 미리 확인을 다시 해 주세요.";
    const identity = ({ raw, source }: MatchFile) => [raw.relativePath, source.size, source.lastModified];
    const signatures = ({ matches }: BrowserBridgeRawMatchPlan) => matches.map(({ assets }) => assets.map(identity));
    if (JSON.stringify(signatures(plan)) !== JSON.stringify(signatures(current))) throw new Error(needsPreview);
    for (const [index, { assets }] of plan.matches.entries()) {
      signal.throwIfAborted();
      for (const [assetIndex, original] of assets.entries()) {
        if (!await original.raw.fileHandle.isSameEntry(current.matches[index].assets[assetIndex].raw.fileHandle)) throw new Error(needsPreview);
      }
    }
    const moving = action === "move";
    if (moving && typeof rawFolder.removeEntry !== "function") {
      throw new Error("이 브라우저에서는 RAW 이동을 지원하지 않습니다.");
    }
    const result: BridgeRawCopyResult = {
      ...plan.result, alreadyCopied: 0, preview: undefined, issues: [...plan.result.issues],
      ...(moving ? { moved: 0 } : {}),
    };
    const total = plan.matches.length;
    if (!total) return result;
    signal.throwIfAborted();
    const output = await openLocalMatchOutputFolder(rawFolder, outputName);
    await assertOutputLocation(rawFolder, output, outputName);
    const destinations = await indexDestination(output, signal);
    const report = (processed: number, currentFile: string) => onProgress?.({
      processed, completed: (result.moved ?? result.copied) + result.alreadyCopied,
      total, currentFile, errors: result.failed,
    });
    const verified: VerifiedMatch[] = [];
    for (const [index, match] of plan.matches.entries()) {
      if (moving && signal.aborted) return result;
      signal.throwIfAborted();
      const { file, assets } = match;
      report(index, assets[0].raw.fileHandle.name);
      try {
        const copies = [];
        for (const asset of assets) {
          copies.push(await copyCheckedLocalMatchFile(asset, output, destinations, signal));
        }
        if (moving) verified.push({ match, copies });
        else if (copies.every(({ alreadyPresent }) => alreadyPresent)) result.alreadyCopied += 1;
        else result.copied += 1;
      } catch (error) {
        if (moving && signal.aborted) return result;
        signal.throwIfAborted();
        result.failed += 1;
        result.issues.push(issue(file, "error", error instanceof Error ? error.message : "RAW를 복사하지 못했습니다."));
        if (moving) return result;
      }
      report(index + 1, assets[0].raw.fileHandle.name);
    }
    if (moving) {
      await removeVerifiedRawSources(plan, output, verified, result, signal, report);
    }
    report(total, "");
    return result;
  });
}

async function removeVerifiedRawSources(
  { rawFolder, outputName }: BrowserBridgeRawMatchPlan,
  output: FileSystemDirectoryHandle,
  verified: VerifiedMatch[],
  result: BridgeRawCopyResult,
  signal: AbortSignal,
  report: (processed: number, currentFile: string) => void,
) {
  const assertOutputUnchanged = async () => {
    const current = await rawFolder.getDirectoryHandle(outputName);
    if (!await current.isSameEntry(output)) {
      throw new Error("결과 폴더가 변경되었습니다. 미리 확인을 다시 해 주세요.");
    }
  };
  const assertMatchUnchanged = async ({ copies }: VerifiedMatch) => {
    await Promise.all(copies.map((copy) => assertLocalMatchCopyUnchanged(copy, output)));
  };
  const recordFailure = (entry: VerifiedMatch, error: unknown) => {
    result.failed += 1;
    result.issues.push(issue(entry.match.file, "error", error instanceof Error ? error.message : "RAW 이동에 실패했습니다."));
  };

  // Verify the entire batch before deleting the first RAW.
  report(verified.length, "복사한 RAW와 XMP를 다시 확인 중");
  for (const entry of verified) {
    if (signal.aborted) return;
    try {
      await assertMatchUnchanged(entry);
    } catch (error) {
      recordFailure(entry, error);
      return;
    }
  }
  for (const entry of verified) {
    const [{ raw }] = entry.match.assets;
    if (signal.aborted) return;
    report(verified.length, raw.fileHandle.name + " 원본 제거 중");
    try {
      await assertOutputUnchanged();
      await Promise.all(entry.copies.map(({ file, destination }) => verifyResultFile(file, output, destination, signal)));
      if (signal.aborted) return;
      await raw.dirHandle.removeEntry(raw.fileHandle.name);
      result.moved = (result.moved ?? 0) + 1;
    } catch (error) {
      if (!signal.aborted) recordFailure(entry, error);
      return;
    }
  }
}
