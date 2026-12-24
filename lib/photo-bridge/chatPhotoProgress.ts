import type { BridgeChatJob } from "@/lib/photo-bridge/chatPhotoTask";
import type { RemoteJobProgress } from "@/lib/remote-jobs/progress";
import type { BridgeRawCopyResult } from "@/lib/selectMatch/bridgeRawCopyTypes";

type BridgeProgressJob = Pick<BridgeChatJob, "task" | "label" | "count">;

export type BridgeJobProgress = { state: "running" | "done" | "error" | "cancelled"; text: string; current?: number; total?: number };

type RemoteProgress = {
  status: string;
  progress?: RemoteJobProgress;
  result?: Partial<BridgeRawCopyResult> & { jpgCount?: number; sceneCount?: number };
  message?: string;
  error?: string;
};

export function bridgeRemoteProgress(job: BridgeProgressJob, detail: RemoteProgress): BridgeJobProgress {
  const { status, result, progress } = detail;
  const total = progress?.total ?? job.count;
  if (status === "CANCELED") return { state: "cancelled", text: detail.message || "작업을 취소했습니다." };
  if (status === "FAILED") return { state: "error", text: detail.error || detail.message || "사진 작업이 실패했습니다." };
  if (status === "COMPLETED") {
    if (job.task === "raw-match" && typeof result?.copied === "number") {
      return { state: result.failed ? "error" : "done", text: `선택 ${result.selected}장 · 복사 완료 ${result.copied}장 · RAW 못 찾음 ${result.missing}장 · 중복 ${result.duplicates}장 · 이미 있음 ${result.alreadyCopied}장${result.failed ? ` · 오류 ${result.failed}장` : ""}` };
    }
    if (job.task === "classification" && typeof result?.sceneCount === "number") {
      return { state: "done", text: `사진 ${result.jpgCount ?? total ?? 0}장 · ${result.sceneCount}개 장면 분류 완료` };
    }
    return { state: "done", text: `${job.label} 완료` };
  }
  return { state: "running", text: progress?.message ?? detail.message ?? (status === "QUEUED" ? "작업 대기 중" : "진행 중"), current: progress?.current ?? 0, total };
}

export type BridgeProjectDetail = {
  status: string;
  jpg_count?: number;
  merged_jpg_count?: number;
  classified_jpg_count?: number;
  scene_count?: number;
  merge_error?: string;
  copy_error?: string;
  classification_error?: string;
  job?: RemoteProgress;
};

export function bridgeProjectProgress(job: BridgeProgressJob, project: BridgeProjectDetail): BridgeJobProgress {
  const { status } = project;
  if (job.task === "jpg-prep" && /^(?:MERGE_COMPLETED|CLASSIFY_|COPY_)/u.test(status)) {
    return { state: "done", text: `JPG ${project.merged_jpg_count ?? project.jpg_count ?? 0}장 정리 완료` };
  }
  if (status === "CLASSIFY_COMPLETED") return { state: "done", text: `사진 ${project.classified_jpg_count ?? project.jpg_count ?? 0}장 · ${project.scene_count ?? 0}개 장면 분류 완료` };
  if (/FAILED|ERROR|REVIEW_REQUIRED/u.test(status)) {
    return { state: "error", text: project.classification_error || project.copy_error || project.merge_error || "작업 상태를 확인해 주세요." };
  }
  if (project.job && ["RUNNING", "QUEUED"].includes(project.job.status)) return bridgeRemoteProgress(job, project.job);
  return { state: "running", text: status === "MERGING" ? "JPG 정리 중" : status === "CLASSIFYING" ? "사진 분류 중" : "작업 대기 중", total: job.count };
}
