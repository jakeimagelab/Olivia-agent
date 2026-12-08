"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import type { PhotoXmpRatingWritePayload, PhotoXmpRatingWriteResult } from "@/lib/photo-bridge/xmpRatingWriteTypes";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";
import { SelectMatchButton } from "./SelectMatchControls";
import { usePhotoStudioExecution } from "./PhotoStudioExecutionContext";

const PhotoSourcePicker = dynamic(() => import("@/components/photo-classifier/PhotoSourcePicker"), { ssr: false });
const RATING = 5;

type RatingJob = {
  id: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED";
  result?: PhotoXmpRatingWriteResult;
  progress?: { message?: string };
  error?: string;
  message?: string;
};

async function readJob(response: Response): Promise<RatingJob> {
  const { job, error } = await response.json().catch(() => ({}));
  if (!response.ok || !job?.id || !["QUEUED", "RUNNING", "COMPLETED", "FAILED", "CANCELED"].includes(job.status)) {
    throw new Error(typeof error === "string" ? error : "별점 쓰기 작업을 확인하지 못했습니다.");
  }
  return job;
}

export default function BridgeRatingWriteAction({
  fileNames,
  workFolder,
}: {
  fileNames: string[];
  workFolder?: RemoteNasSelection;
}) {
  const { workerPresence } = usePhotoStudioExecution();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [confirmFolder, setConfirmFolder] = useState<RemoteNasSelection | null>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<PhotoXmpRatingWriteResult | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  useEffect(() => () => requestRef.current?.abort(), []);

  const disabledReason = workerPresence.online === false
    ? "Mac Studio가 꺼져 있어요"
    : workerPresence.online === null
      ? "Mac Studio 연결 상태를 확인하고 있어요."
      : !fileNames.length ? "별점을 넣을 JPG 파일명이 없습니다." : "";
  const count = fileNames.length.toLocaleString("ko-KR");
  const hasErrors = Boolean(result?.missingFileNames.length || result?.mismatchedFileNames.length);
  const originalStorage = /^Workstation(?:\s*\(|\/|$)/iu.test(confirmFolder?.displayPath ?? "");

  async function writeRating(folder: RemoteNasSelection) {
    if (disabledReason || requestRef.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    requestRef.current = controller;
    setConfirmFolder(null);
    setProgress("Mac Studio에서 별점 쓰기 준비 중…");
    setError("");
    setResult(null);
    try {
      const payload: PhotoXmpRatingWritePayload = { remote_path: folder.path, file_names: fileNames, rating: RATING };
      let job = await readJob(await fetch("/api/remote-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "PHOTO_XMP_RATING_WRITE", payload }),
        signal,
      }));
      while (job.status === "QUEUED" || job.status === "RUNNING") {
        setProgress(job.progress?.message || "Mac Studio에서 별점 쓰기 진행 중…");
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        job = await readJob(await fetch(`/api/remote-jobs?id=${encodeURIComponent(job.id)}`, { cache: "no-store", signal }));
      }
      if (job.status !== "COMPLETED") throw new Error(job.error || job.message || "별점을 기록하지 못했습니다.");
      if (job.result?.status !== "PHOTO_XMP_RATING_WRITE_COMPLETED") throw new Error("별점 검증 결과를 확인하지 못했습니다.");
      setResult(job.result);
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : "별점을 기록하지 못했습니다.");
    } finally {
      requestRef.current = null;
      if (!signal.aborted) setProgress("");
    }
  }

  return (
    <div style={{ display: "grid", justifyItems: "center", gap: 8, fontSize: 12 }}>
      {confirmFolder ? (
        <div role="group" aria-label="별점 쓰기 확인">
          <p>확정 {count}장에 별점 5를 넣습니다. JPG 파일 안에 저장됩니다.</p>
          <p style={{ overflowWrap: "anywhere" }}>{confirmFolder.displayPath}</p>
          {originalStorage ? <p><strong>원본 JPG에 기록됩니다</strong></p> : null}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, justifyContent: "center" }}>
            <SelectMatchButton variant="secondary" onClick={() => setConfirmFolder(null)}>취소</SelectMatchButton>
            <SelectMatchButton variant="secondary" disabled={Boolean(disabledReason)} onClick={() => void writeRating(confirmFolder)}>별점 쓰기</SelectMatchButton>
          </div>
        </div>
      ) : (
        <SelectMatchButton variant="secondary" disabled={Boolean(disabledReason || progress)} onClick={() => {
          if (workFolder && /^root-\d+(?:\/|$)/u.test(workFolder.path)) setConfirmFolder(workFolder);
          else setPickerOpen(true);
        }}>
          Bridge 별점 5 넣기
        </SelectMatchButton>
      )}

      {disabledReason ? <div role="status">{disabledReason}</div> : null}
      {progress ? <div role="status">{progress}</div> : null}
      {error ? <div role="alert" style={{ color: "var(--tool-run, #d25a33)" }}>{error}</div> : null}
      {result ? (
        <div role="status">
          <strong>{hasErrors
            ? `JPG ${result.foundCount}장 중 ${result.verifiedCount}장 별점 5 완료`
            : `${result.verifiedCount}장 별점 5 완료 · Bridge에서 새로고침(F5)`}</strong>
          {result.sidecarFoundCount ? <p>XMP 사이드카 {result.sidecarVerifiedCount}/{result.sidecarFoundCount}개 확인</p> : null}
          {result.missingFileNames.length ? <p>못 찾은 파일 · {result.missingFileNames.join(", ")}</p> : null}
          {result.mismatchedFileNames.length ? <p>별점 확인 실패 · {result.mismatchedFileNames.join(", ")}</p> : null}
        </div>
      ) : null}
      {pickerOpen ? <PhotoSourcePicker purpose="xmp-rating" onCancel={() => setPickerOpen(false)} onSelectRemote={(folder) => { setConfirmFolder(folder); setPickerOpen(false); }} /> : null}
    </div>
  );
}
