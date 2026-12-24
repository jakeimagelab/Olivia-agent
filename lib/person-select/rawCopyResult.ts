import type { BridgeRawCopyResult } from "@/lib/selectMatch/bridgeRawCopyTypes";

export const PERSON_SELECT_RAW_COPY_SOURCES = ["submitted", "current", "picked"] as const;
export type PersonSelectRawCopySource = (typeof PERSON_SELECT_RAW_COPY_SOURCES)[number];

const ISSUE_REASONS = { missing: "raw_missing", duplicate: "multiple_candidates", error: "copy_failed" } as const;
const pathKey = (path: string) => path.normalize("NFC").replaceAll("\\", "/").toLocaleLowerCase("ko-KR");

/** Bridge와 같은 RAW 작업의 결과를 사진프로젝트가 보여 주던 결과 형식으로 옮긴다. */
export function personSelectRawCopyResult({ result, mode, source, ownerByPath, previous }: {
  result: BridgeRawCopyResult;
  mode: "copy" | "move";
  source: PersonSelectRawCopySource;
  ownerByPath: ReadonlyMap<string, string>;
  previous: Record<string, unknown> | null;
}): Record<string, unknown> {
  const owners = new Map([...ownerByPath].map(([path, owner]) => [pathKey(path), owner]));
  const copy = {
    mode: "copy",
    transfer: mode,
    source,
    selectedCount: result.selected,
    matchedCount: (mode === "move" ? result.moved : result.copied) ?? 0,
    alreadyCopiedCount: result.alreadyCopied,
    outputDir: result.outputDir,
    reviewRequired: result.issues.map((issue) => ({
      owner: owners.get(pathKey(issue.relativePath)) ?? "고객 확인 필요",
      jpg: issue.fileName,
      reason: ISSUE_REASONS[issue.kind],
      error: issue.detail,
      candidates: [],
    })),
  };
  // 로우 셀렉을 되돌릴 기록이 남아 있으면 RAW 매칭 결과로 덮지 않고 함께 남긴다.
  return previous?.mode === "mark" && Array.isArray(previous.markedSidecars) && previous.markedSidecars.length
    ? { ...previous, copyResult: copy } : copy;
}
