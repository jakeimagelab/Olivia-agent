import { RAW_DOWNLOAD_MARKS_CLEANUP_ACTION } from "@/lib/selectMatch/rawDownloadMarks";
import { FIRST_ROUND_JPG_ACTION } from "@/lib/photo-workspace/firstRoundJpg";
import { BRIDGE_RAW_CHECKED_ACTION, BRIDGE_RAW_COPY_ACTION } from "@/lib/selectMatch/bridgeRawCopyTypes";
import { BRIDGE_FILE_ACTION } from "@/lib/photo-bridge/fileActions";

export const PHOTO_TASK_ACTIONS = [
  "PHOTO_SORT", "PHOTO_PREPARE_SOURCE", FIRST_ROUND_JPG_ACTION, "PHOTO_STAGE_JPG", "PHOTO_CLASSIFY_WORK",
  "PERSON_SELECT_IMPORT", "PERSON_SELECT_DELIVERY_IMPORT", "PERSON_SELECT_DELIVERY_DOWNLOAD",
  "PERSON_SELECT_GALLERY_IMPORT", "PERSON_SELECT_GALLERY_DOWNLOAD", "PERSON_SELECT_COLOR_MATCH", "PERSON_SELECT_COLOR_RENDER",
  "PHOTO_COLOR_MATCH", "PHOTO_COLOR_RENDER", "PERSON_SELECT_DELIVERY_PURGE", "PERSON_SELECT_RAW_MATCH",
  BRIDGE_RAW_COPY_ACTION, BRIDGE_RAW_CHECKED_ACTION, RAW_DOWNLOAD_MARKS_CLEANUP_ACTION, BRIDGE_FILE_ACTION,
];

export const PHOTO_TASK_EXPIRY_MS = 24 * 60 * 60_000;
export const PHOTO_TASK_EXPIRED_MESSAGE = "24시간 동안 대기하여 작업이 만료됐습니다.";

type CountedJob = { id: string; status: string };

/** 상단 작업 배지 숫자. 지금 돌아가거나 실패한 원격 작업만 세고, 승인 대기는 대표님 확인에서만 센다. */
export function countActiveRemoteWork(input: {
  jobs: readonly CountedJob[];
  progress: readonly { remoteJob?: CountedJob | null }[];
  dismissedIds: readonly string[];
}) {
  // 같은 작업이 두 조회에 모두 있으면 더 자주 갱신되는 사진 작업 목록의 상태를 따른다.
  const statuses = new Map([...input.progress.flatMap(({ remoteJob }) => remoteJob ? [remoteJob] : []), ...input.jobs].map(({ id, status }) => [id, status]));
  return [...statuses].filter(([id, status]) => (status === "RUNNING" || status === "FAILED") && !input.dismissedIds.includes(id)).length;
}

export function photoTaskNeedsAttention(status: string) {
  return status === "QUEUED" || status === "RUNNING" || status === "FAILED";
}
