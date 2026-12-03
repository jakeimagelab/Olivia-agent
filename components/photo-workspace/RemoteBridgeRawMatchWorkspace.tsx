"use client";

import { AlertTriangle, CheckCircle2, Link2, LoaderCircle } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

import type { BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import { mapWithConcurrency } from "@/lib/photo-classifier/browserProcessing";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";
import { readJpgCaptureTime } from "@/lib/selectMatch/captureTimeReader";
import type { RemoteBridgeRawMatchResult } from "@/lib/selectMatch/remoteBridgeRawMatchTypes";
import { C } from "@/lib/theme";
import { usePhotoStudioExecution } from "./PhotoStudioExecutionContext";

type MatchJpg = Pick<BridgeJpgFile, "name" | "relativePath" | "size" | "captureTimestamp" | "timestampSource" | "file">;

type Job = {
  id: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED";
  progress?: { current?: number; total?: number; message?: string } | null;
  result?: RemoteBridgeRawMatchResult | null;
  error?: string | null;
  message?: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseJob(value: unknown): Job {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.status !== "string") {
    throw new Error("RAW 매칭 작업 상태를 읽지 못했습니다.");
  }
  return value as unknown as Job;
}

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function remotePathParts(selection: RemoteNasSelection): string[] {
  return selection.path.split("/").map((part) => part.trim()).filter(Boolean);
}

export function buildRemoteBridgeRawMatchPayload(
  selection: RemoteNasSelection,
  selectedJpgs: readonly MatchJpg[],
  options: { rawOnly?: boolean; linkedJpgSourcePath?: string } = {},
) {
  const parts = remotePathParts(selection);
  const rawOnly = options.rawOnly === true;
  const projectIndex = parts.length > 1 && /^root-\d+$/iu.test(parts[0]) ? 1 : 0;
  const selectedFolderName = parts.length === 1 && /^root-\d+$/u.test(parts[0])
    ? selection.displayPath.split(/[\\/]/u).at(-1)
    : parts.at(-1);
  const projectFolderName = (rawOnly ? selectedFolderName : parts[projectIndex])?.normalize("NFC") ?? "";
  const currentJpgDirectory = rawOnly ? "" : parts.slice(projectIndex + 1).join("/");
  if (!projectFolderName || (!rawOnly && !currentJpgDirectory)) throw new Error("촬영 폴더와 JPG 하위 경로를 확인하지 못했습니다.");
  return {
    projectRoot: {
      projectKey: selection.path,
      folderName: projectFolderName,
      relativePath: rawOnly ? selection.path : projectFolderName,
      kind: "raw" as const,
    },
    ...(rawOnly && options.linkedJpgSourcePath ? { linkedJpgSourcePath: options.linkedJpgSourcePath } : {}),
    ...(rawOnly ? {} : { currentJpgDirectory }),
    selectedJpgs: selectedJpgs.map((jpg) => ({
      name: jpg.name,
      relativePath: rawOnly
        ? jpg.relativePath || jpg.name
        : [currentJpgDirectory, jpg.relativePath || jpg.name].filter(Boolean).join("/"),
      size: jpg.size,
      captureTimeMs: jpg.timestampSource === "mtime" ? null : jpg.captureTimestamp ?? null,
    })),
    ...(rawOnly ? { moveJpgs: false } : { moveJpgs: true, deliveredFolderName: "1차보정본" }),
    openOutput: true,
  };
}

export async function prepareRemoteBridgeRawMatchPayload(
  selection: RemoteNasSelection,
  selectedJpgs: readonly MatchJpg[],
  options: { rawOnly?: boolean; linkedJpgSourcePath?: string } = {},
) {
  const withCaptureTimes = await mapWithConcurrency([...selectedJpgs], 6, async (jpg) => {
    if (!jpg.file || (jpg.captureTimestamp !== undefined && jpg.timestampSource !== "mtime")) return jpg;
    const capture = await readJpgCaptureTime(jpg.file).catch(() => null);
    return capture ? { ...jpg, captureTimestamp: capture.timestampMs, timestampSource: "datetime_original" as const } : jpg;
  });
  return buildRemoteBridgeRawMatchPayload(selection, withCaptureTimes, options);
}

export default function RemoteBridgeRawMatchWorkspace({
  remoteSelection,
  selectedJpgs,
  rawOnly,
  dark = false,
  linkedJpgSourcePath,
  onChangeFolder,
}: {
  remoteSelection: RemoteNasSelection;
  selectedJpgs: readonly MatchJpg[];
  rawOnly: true;
  dark?: boolean;
  linkedJpgSourcePath?: string;
  onChangeFolder: () => void;
}) {
  const { workerPresence } = usePhotoStudioExecution();
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const workerDisabledReason = workerPresence.online === false
    ? "Mac Studio가 꺼져 있어요"
    : workerPresence.online === null ? "Mac Studio 연결 상태를 확인하고 있어요." : null;
  const disabledReason = workerDisabledReason ?? (selectedJpgs.length ? null : "Bridge에서 매칭할 사진을 먼저 골라 주세요.");
  const payloadShapeValid = useMemo(() => {
    try {
      buildRemoteBridgeRawMatchPayload(remoteSelection, selectedJpgs, { rawOnly });
      return true;
    } catch {
      return false;
    }
  }, [rawOnly, remoteSelection, selectedJpgs]);
  const result = job?.status === "COMPLETED" ? job.result ?? null : null;
  const failureCount = result?.failures.length ?? 0;
  const progressCurrent = job?.progress?.current ?? 0;
  const progressTotal = job?.progress?.total ?? selectedJpgs.length;
  const progressPercent = progressTotal > 0 ? Math.round((progressCurrent / progressTotal) * 100) : 0;
  const textColor = dark ? "rgba(255,255,255,.88)" : C.txt;
  const mutedColor = dark ? "rgba(255,255,255,.52)" : C.muted;
  const borderColor = dark ? "rgba(255,255,255,.13)" : C.border;
  const cardColor = dark ? "rgba(255,255,255,.04)" : C.light;
  const insetColor = dark ? "rgba(0,0,0,.16)" : C.bg;
  const accentColor = dark ? "#4FD8B8" : C.teal;
  const outputDisplayPath = `${remoteSelection.displayPath.replace(/[\\/]+$/u, "") || remoteSelection.rootName}/Selected_RAW`;

  const run = useCallback(async () => {
    if (disabledReason || busy) return;
    if (!payloadShapeValid) {
      setError("촬영 폴더와 JPG 하위 경로를 확인하지 못했습니다.");
      return;
    }
    setBusy(true);
    setError("");
    setJob(null);
    try {
      const payload = await prepareRemoteBridgeRawMatchPayload(remoteSelection, selectedJpgs, { rawOnly, linkedJpgSourcePath });
      const createdResponse = await fetch("/api/remote-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "PHOTO_BRIDGE_RAW_MATCH", payload }),
      });
      const createdBody: unknown = await createdResponse.json().catch(() => ({}));
      if (!createdResponse.ok || !isRecord(createdBody)) {
        throw new Error(isRecord(createdBody) && typeof createdBody.error === "string" ? createdBody.error : "RAW 매칭 작업을 만들지 못했습니다.");
      }
      let next = parseJob(createdBody.job);
      setJob(next);
      while (next.status === "QUEUED" || next.status === "RUNNING") {
        await wait(1_000);
        const response = await fetch(`/api/remote-jobs?id=${encodeURIComponent(next.id)}`, { cache: "no-store" });
        const body: unknown = await response.json().catch(() => ({}));
        if (!response.ok || !isRecord(body)) throw new Error("RAW 매칭 작업 상태를 확인하지 못했습니다.");
        next = parseJob(body.job);
        setJob(next);
      }
      if (next.status !== "COMPLETED") throw new Error(next.error || next.message || "RAW 매칭 작업에 실패했습니다.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "RAW 매칭 작업에 실패했습니다.");
    } finally {
      setBusy(false);
    }
  }, [busy, disabledReason, linkedJpgSourcePath, payloadShapeValid, rawOnly, remoteSelection, selectedJpgs]);

  return (
    <section style={{ display: "grid", gap: 14, color: textColor, maxWidth: rawOnly ? 760 : undefined, margin: rawOnly ? "28px auto" : undefined, padding: rawOnly ? "0 24px" : undefined }}>
      <div style={{ border: `1px solid ${borderColor}`, borderRadius: 12, background: cardColor, padding: 18 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Link2 size={18} color={accentColor} aria-hidden="true" />
          <div><strong style={{ fontSize: 15 }}>RAW 매칭 실행</strong><p style={{ margin: "4px 0 0", color: mutedColor, fontSize: 12 }}>{linkedJpgSourcePath ? "Mac Studio가 선택한 JPG에 맞는 RAW를 찾아 Selected_RAW 폴더에 복사합니다." : "Mac Studio가 선택한 RAW 폴더에서 파일명과 촬영시각을 확인합니다."}</p></div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 10, marginTop: 16 }}>
          <div style={{ borderRadius: 10, background: insetColor, padding: 14 }}><span style={{ display: "block", color: mutedColor, fontSize: 11 }}>확정 셀렉</span><b style={{ display: "block", marginTop: 4, color: dark ? accentColor : C.orange, fontSize: 22 }}>{selectedJpgs.length.toLocaleString("ko-KR")}장</b></div>
          <div style={{ borderRadius: 10, background: insetColor, padding: 14 }}><span style={{ display: "block", color: mutedColor, fontSize: 11 }}>선택한 RAW 폴더</span><b style={{ display: "block", marginTop: 6, fontSize: 13 }}>{remoteSelection.displayPath}</b></div>
          <div style={{ borderRadius: 10, background: insetColor, padding: 14 }}><span style={{ display: "block", color: mutedColor, fontSize: 11 }}>결과 폴더</span><b style={{ display: "block", marginTop: 6, fontSize: 13, overflowWrap: "anywhere" }}>{outputDisplayPath}</b></div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 16, flexWrap: "wrap" }}>
          <button type="button" disabled={Boolean(disabledReason) || busy} onClick={() => void run()} style={{ border: Boolean(disabledReason) || busy ? `1px solid ${borderColor}` : 0, borderRadius: 9, padding: "10px 18px", background: Boolean(disabledReason) || busy ? "transparent" : dark ? "#37C39D" : C.orange, color: Boolean(disabledReason) || busy ? mutedColor : dark ? "#103E36" : "white", fontWeight: 600, cursor: Boolean(disabledReason) || busy ? "not-allowed" : "pointer" }}>
            {busy ? "RAW 매칭 실행 중…" : `RAW 매칭 실행 (${selectedJpgs.length.toLocaleString("ko-KR")}장)`}
          </button>
          {disabledReason ? <span style={{ color: "#b4472a", fontSize: 12 }}>{disabledReason}</span> : null}
          <button type="button" disabled={busy || Boolean(workerDisabledReason)} onClick={onChangeFolder} style={{ border: `1px solid ${borderColor}`, borderRadius: 9, padding: "9px 14px", background: "transparent", color: mutedColor, font: "inherit", fontSize: 12 }}>폴더 변경</button>
        </div>
      </div>

      {job && (job.status === "QUEUED" || job.status === "RUNNING") ? <div style={{ border: `1px solid ${borderColor}`, borderRadius: 12, background: cardColor, padding: 16 }} role="status"><div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}><span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}><LoaderCircle size={16} className="spin" />{job.progress?.message || "Mac Studio 작업 대기 중"}</span><b>{progressPercent}%</b></div><div style={{ height: 8, marginTop: 10, borderRadius: 99, overflow: "hidden", background: borderColor }}><div style={{ width: `${progressPercent}%`, height: "100%", background: accentColor }} /></div></div> : null}
      {error ? <div role="alert" style={{ border: "1px solid rgba(229,138,113,.7)", borderRadius: 12, background: dark ? "rgba(201,74,30,.12)" : "#fff0ea", color: dark ? "#F0A98C" : "#a13c20", padding: 16, whiteSpace: "pre-wrap" }}><strong style={{ display: "flex", gap: 8, alignItems: "center" }}><AlertTriangle size={17} />RAW 매칭 실패</strong><p style={{ margin: "8px 0 0", fontSize: 12, lineHeight: 1.6 }}>{error}</p></div> : null}
      {result ? (
        <div style={{ border: `1px solid ${borderColor}`, borderRadius: 12, background: cardColor, padding: 16 }}>
          <div role="status">
            <strong style={{ display: "flex", gap: 8, alignItems: "center" }}>
              {failureCount ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} color={accentColor} />}
              {failureCount ? "RAW 매칭 결과" : "RAW 매칭 완료"}
            </strong>
            <p style={{ margin: "8px 0 0", lineHeight: 1.7 }}>
              성공 {result.copied}장 · 이미 복사됨 {result.alreadyCopied}장 · 실패 {failureCount}장
            </p>
            <p style={{ margin: "6px 0 0", color: mutedColor, fontSize: 12, overflowWrap: "anywhere" }}>결과 폴더 {outputDisplayPath}</p>
          </div>
          {failureCount ? (
            <ul aria-label="실패한 사진" style={{ paddingInlineStart: 20, color: dark ? "#F0A98C" : "#a13c20", fontSize: 12 }}>
              {result.failures.map(({ fileName, error, stage }, index) => <li key={`${stage}-${index}`}>{fileName} · {error}</li>)}
            </ul>
          ) : null}
          {result.warnings?.length ? (
            <details style={{ marginTop: 10, color: mutedColor, fontSize: 12 }}>
              <summary>촬영시각 없이 파일명으로 확정 {result.warnings.length}장</summary>
              <ul style={{ paddingInlineStart: 20 }}>
                {result.warnings.map(({ fileName, warning }, index) => <li key={`${fileName}-${index}`}>{fileName} · {warning}</li>)}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
