import type { PhotoStorageProject } from "@/lib/photo-storage/types";
import type { StatusPanelEntry } from "@/lib/system-status/panelTypes";

export type PhotoWork = "JPG정리" | "분류";
export type PhotoWorkState =
  | { state: "running"; text: string; percent: number | null }
  | { state: "done" }
  | { state: "failed"; reason: string };

const FAILED = new Set(["REVIEW_REQUIRED", "ERROR", "MERGE_FAILED", "COPY_FAILED", "CLASSIFY_FAILED"]);
const WAITING = new Set(["READY", "DEFERRED", "MERGE_APPROVED", "CLASSIFY_APPROVED", "COPY_QUEUED", "CLASSIFY_QUEUED"]);
const STEP: Record<string, string> = { COPYING: "JPG 복사 중", COPY_VERIFYING: "JPG 복사 확인 중", CLASSIFY_VERIFYING: "분류 확인 중" };

function counts(value: unknown) {
  const { current, total } = (value ?? {}) as { current?: unknown; total?: unknown };
  return typeof current === "number" && typeof total === "number" && total > 0 ? { current, total } : null;
}

/** [진행]을 누른 줄에 보여줄 상태. 완료·실패는 폴더의 실제 단계로만 판단하고, 장수는 돌고 있는 작업의 보고를 쓴다. */
export function photoWorkState(
  work: PhotoWork,
  project: Pick<PhotoStorageProject, "status"> & Partial<PhotoStorageProject> | undefined,
  progress: StatusPanelEntry[] = [],
  issues: StatusPanelEntry[] = [],
): PhotoWorkState {
  const status = project?.status;
  if (status && FAILED.has(status)) {
    const issue = issues.find(({ kind, projectId }) => kind === "photo_failure" && projectId === project.id);
    return { state: "failed", reason: project.merge_error || project.copy_error || project.classification_error || issue?.detail || "실패 이유가 기록되지 않았어요." };
  }
  if (status === "CLASSIFY_COMPLETED" || (work === "JPG정리" && status && !WAITING.has(status) && status !== "MERGING")) return { state: "done" };
  const job = progress.find(({ kind, projectId }) => kind === "remote_job_progress" && Boolean(projectId) && projectId === project?.id)?.remoteJob;
  const saved = status === "MERGING" ? project?.merge_progress : status === "COPYING" ? project?.copy_progress : status === "CLASSIFYING" ? project?.classification_progress : null;
  const count = counts(job?.progress) ?? counts(saved);
  const waiting = !count && (!status || WAITING.has(status)) && job?.status !== "RUNNING";
  const label = waiting ? `${work} 대기 중` : STEP[status ?? ""] ?? `${work} 중`;
  if (!count) return { state: "running", text: label, percent: null };
  return {
    state: "running",
    text: `${label} · ${count.current.toLocaleString("ko-KR")} / ${count.total.toLocaleString("ko-KR")}장`,
    percent: Math.max(0, Math.min(100, Math.round(count.current / count.total * 100))),
  };
}
