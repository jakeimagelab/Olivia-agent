import { haveSameFileContents } from "@/lib/metadataSelect/copy";
import { buildMatchLogCsv, type ApprovedCaptureMatch, type CaptureMatchPreflight, type MatchLogRow } from "@/lib/selectMatch/captureMatch";
import { formatCaptureTime, readRawCaptureTime } from "@/lib/selectMatch/captureTime";
import { resolveRawMatchDestinationDirectories } from "@/lib/selectMatch/rawMatchDestination";
import { relativeToDirectoryRoot } from "@/lib/selectMatch/workspaceHelpers";

type LocalRawMatchOptions = {
  rawDirectory: FileSystemDirectoryHandle;
  preflight: CaptureMatchPreflight;
  approvedMatches: readonly ApprovedCaptureMatch[];
  shouldCancel: () => boolean;
  onProgress: (progress: { cur: number; total: number; msg: string }) => void;
};

async function copyVerified(file: File, folder: FileSystemDirectoryHandle) {
  const existing = await folder.getFileHandle(file.name).catch((error: unknown) => {
    if (error instanceof DOMException && error.name === "NotFoundError") return null;
    throw error;
  });
  if (existing) {
    if (await haveSameFileContents(file, await existing.getFile())) return "alreadyCopied";
    throw new Error("결과 폴더에 내용이 다른 같은 이름의 파일이 있습니다.");
  }

  const destination = await folder.getFileHandle(file.name, { create: true });
  try {
    await file.stream().pipeTo(await destination.createWritable());
    if (!await haveSameFileContents(file, await destination.getFile())) throw new Error("복사한 RAW 내용이 원본과 일치하지 않습니다.");
    return "copied";
  } catch (error) {
    await folder.removeEntry(file.name).catch(() => undefined);
    throw error;
  }
}

async function copyApprovedMatches({ rawDirectory, preflight, approvedMatches, shouldCancel, onProgress }: LocalRawMatchOptions) {
  const outputName = "Selected_RAW";
  const result = { copied: 0, alreadyCopied: 0, failedNames: [] as string[], processed: 0, logWritten: false, outputPath: "" };
  if (shouldCancel()) return result;
  const output = await rawDirectory.getDirectoryHandle(outputName, { create: true });
  result.outputPath = `${rawDirectory.name}/${outputName}`;
  const paths = approvedMatches.map(({ candidate }) => relativeToDirectoryRoot(candidate.entry.relativePath, rawDirectory.name));
  const destinations = resolveRawMatchDestinationDirectories(paths, outputName);
  const log = new Map<string, MatchLogRow>(preflight.items.map(item => [item.id, {
    jpgName: item.jpg.name,
    jpgPath: item.jpg.relativePath,
    jpgCaptureTime: item.jpgCaptureTime,
    rawPath: item.candidates.map(candidate => candidate.entry.relativePath).join(" | "),
    rawCaptureTime: null,
    rawCaptureTimeText: item.candidates.map(candidate => formatCaptureTime(candidate.captureTime)).join(" | "),
    result: "건너뜀",
  }]));

  for (const [index, { item, candidate, manual }] of approvedMatches.entries()) {
    if (shouldCancel()) break;
    onProgress({ cur: index, total: approvedMatches.length, msg: `${item.jpg.name}의 RAW를 확인하고 있습니다.` });
    try {
      const file = await candidate.entry.fileHandle.getFile();
      if (file.size !== candidate.fileSize || (candidate.captureTime && (await readRawCaptureTime(file))?.timestampMs !== candidate.captureTime.timestampMs)) {
        throw new Error("사전 확인 이후 RAW 파일이 바뀌었습니다. 매칭을 다시 확인해 주세요.");
      }
      let destination = output;
      for (const name of destinations[index].split("/").slice(1)) {
        destination = await destination.getDirectoryHandle(name, { create: true });
      }
      result[await copyVerified(file, destination)] += 1;
      log.set(item.id, {
        jpgName: item.jpg.name,
        jpgPath: item.jpg.relativePath,
        jpgCaptureTime: item.jpgCaptureTime,
        rawPath: candidate.entry.relativePath,
        rawCaptureTime: candidate.captureTime,
        result: manual ? "수동선택" : "확정",
      });
    } catch (error) {
      result.failedNames.push(`${item.jpg.name} — ${error instanceof Error ? error.message : "RAW 복사 실패"}`);
    }
    result.processed += 1;
  }

  try {
    const handle = await output.getFileHandle("_match_log.csv", { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(buildMatchLogCsv([...log.values()]));
      await writable.close();
      result.logWritten = true;
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
  } catch (error) {
    result.failedNames.push(`_match_log.csv — ${error instanceof Error ? error.message : "저장 실패"}`);
  }
  return result;
}

export async function copyLocalRawMatches(options: LocalRawMatchOptions) {
  const directory = options.rawDirectory as FileSystemDirectoryHandle & {
    requestPermission?: (options: { mode: "readwrite" }) => Promise<PermissionState>;
  };
  if (directory.requestPermission && await directory.requestPermission({ mode: "readwrite" }) !== "granted") {
    throw new Error("RAW 폴더 쓰기 권한을 허용해 주세요.");
  }
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  return locks
    ? locks.request("olivia-local-raw-match", () => copyApprovedMatches(options))
    : copyApprovedMatches(options);
}
