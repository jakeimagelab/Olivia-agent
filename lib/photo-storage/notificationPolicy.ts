import type { PhotoStorageProject } from "./types";

export const ACTIVE_PHOTO_PROJECT_STATUSES = new Set<PhotoStorageProject["status"]>([
  "MERGE_APPROVED",
  "MERGING",
  "CLASSIFY_APPROVED",
  "COPY_QUEUED",
  "COPYING",
  "COPY_VERIFYING",
  "CLASSIFY_QUEUED",
  "CLASSIFYING",
  "CLASSIFY_VERIFYING",
]);

export const ACTIONABLE_PHOTO_PROJECT_STATUSES = new Set<PhotoStorageProject["status"]>([
  "READY",
  "DEFERRED",
  "MERGE_COMPLETED",
  "REVIEW_REQUIRED",
  "ERROR",
  "MERGE_FAILED",
  "COPY_FAILED",
  "CLASSIFY_FAILED",
]);

const STALE_PENDING_MS = 30 * 24 * 60 * 60_000;

/** 이 시각보다 먼저 멈춘 승인 대기는 오래된 것으로 본다. */
export function stalePendingCutoff(nowMs = Date.now()): string {
  return new Date(nowMs - STALE_PENDING_MS).toISOString();
}

/** 승인 대기인 채로 30일 넘게 그대로인 폴더. 홈 목록과 진행 질문에서 빼고 따로 묶어 묻는다. */
export function isStalePending(updatedAt: string | null | undefined, nowMs = Date.now()): boolean {
  return Boolean(updatedAt) && new Date(updatedAt!).getTime() < nowMs - STALE_PENDING_MS;
}

export type SceneClassificationRequirement = "required" | "not_required";

export function sceneClassificationRequirement(
  project: Pick<PhotoStorageProject, "nas_department">,
): SceneClassificationRequirement {
  const hasDepartment = Boolean(project.nas_department?.trim());
  // 촬영모드는 한 폴더에 하나라는 전제가 틀렸다. 사진별 AI 판정으로 바뀐 뒤에는
  // 이 레거시 컬럼 유무가 실행 게이트가 되지 않는다.
  return hasDepartment ? "required" : "not_required";
}

export function isPhotoProjectActive(project: Pick<PhotoStorageProject, "status">): boolean {
  return ACTIVE_PHOTO_PROJECT_STATUSES.has(project.status);
}

export function isPhotoProjectActionable(project: Pick<PhotoStorageProject, "status">): boolean {
  return ACTIONABLE_PHOTO_PROJECT_STATUSES.has(project.status);
}

/** 지금 대표님께 물어볼 폴더. [3일 뒤]로 미룬 동안은 빠지고, 미룬 날이 지나면 다시 나온다. */
export function isPhotoProjectAwaitingAnswer(
  project: Pick<PhotoStorageProject, "status" | "notification_deferred_until" | "notification_dismissed_at">,
  nowMs = Date.now(),
): boolean {
  if (!isPhotoProjectActionable(project) || project.notification_dismissed_at) return false;
  return !project.notification_deferred_until || !(new Date(project.notification_deferred_until).getTime() > nowMs);
}

export function isPhotoProjectPendingVisible(
  project: Pick<PhotoStorageProject, "status" | "notification_deferred_until" | "notification_dismissed_at">,
  nowMs = Date.now(),
): boolean {
  if (!isPhotoProjectActionable(project) || project.notification_dismissed_at) return false;
  if (!project.notification_deferred_until) return true;
  const deferredUntil = new Date(project.notification_deferred_until).getTime();
  return Number.isFinite(deferredUntil) && deferredUntil > nowMs;
}
