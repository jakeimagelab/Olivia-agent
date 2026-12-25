import { RAW_DOWNLOAD_MARKS_CLEANUP_ACTION } from "@/lib/selectMatch/rawDownloadMarks";
import { FIRST_ROUND_JPG_ACTION } from "@/lib/photo-workspace/firstRoundJpg";
import { BRIDGE_FILE_ACTION, BRIDGE_FILE_ACTION_LABEL } from "@/lib/photo-bridge/fileActions";
import { BRIDGE_RAW_CHECKED_ACTION, BRIDGE_RAW_COPY_ACTION } from "@/lib/selectMatch/bridgeRawCopyTypes";
import type { PhotoTaskJob } from "./usePhotoTaskJobs";

export const DISMISSED_JOB_STORAGE_KEY = "olivia.photo-task.dismissed-job-ids.v1";
export const MAX_DISMISSED_JOB_IDS = 500;
export const STAGE_LABEL: Record<string, string> = {
  STAGING: "복사 준비 중",
  PREPARING: "JPG정리 중",
  COPYING: "Agentstation 복사 중",
  COPY_VERIFYING: "복사본 검증 중",
  SCANNING: "스캔 중",
  ANALYZING: "분석 중",
  SCENE_ANALYSIS: "장면 분석",
  FEATURE_EXTRACTION: "특징 추출",
  BOUNDARY_ANALYSIS: "경계 분석",
  ORGANIZING: "정리 중",
  FINAL_VERIFYING: "최종 검증 중",
  VERIFYING: "검증 중",
  COLOR_MATCH: "색 맞춤 중",
  COLOR_RENDER: "색 맞춤 저장 중",
};

export function operationLabel(job: PhotoTaskJob): string {
  if (job.action === "PERSON_SELECT_IMPORT") return "개인별 사진 올리기";
  if (job.action === "PERSON_SELECT_DELIVERY_IMPORT") return "보정본 올리기";
  if (job.action === "PERSON_SELECT_DELIVERY_DOWNLOAD") return "보정본 NAS 전달";
  if (job.action === "PERSON_SELECT_GALLERY_IMPORT") return "행사 사진 올리기";
  if (job.action === "PERSON_SELECT_GALLERY_DOWNLOAD") return "행사 사진 원본 준비";
  if (job.action === "PERSON_SELECT_COLOR_MATCH" || job.action === "PHOTO_COLOR_MATCH") return "색 맞춤";
  if (job.action === "PERSON_SELECT_COLOR_RENDER" || job.action === "PHOTO_COLOR_RENDER") return "색 맞춤 저장";
  if (job.action === "PERSON_SELECT_DELIVERY_PURGE") return "보정본 보관 정리";
  if (job.action === "PERSON_SELECT_RAW_MATCH") return "개인별 셀렉 RAW 매칭";
  if (job.action === BRIDGE_RAW_COPY_ACTION) return "RAW 매칭";
  if (job.action === RAW_DOWNLOAD_MARKS_CLEANUP_ACTION) return "RAW 다운로드 표시 정리";
  if (job.action === BRIDGE_RAW_CHECKED_ACTION) {
    if (job.payload?.mode === "preview") return "RAW 미리 확인";
    if (job.payload?.mode === "open") return "RAW 결과 폴더 열기";
    return job.payload?.mode === "move" ? "RAW 이동" : "RAW 복사";
  }
  if (job.action === "PHOTO_PREPARE_SOURCE") return "JPG정리";
  if (job.action === FIRST_ROUND_JPG_ACTION) return "1차보정본 이동";
  if (job.action === BRIDGE_FILE_ACTION) return "파일 " + (BRIDGE_FILE_ACTION_LABEL[job.payload?.action ?? "copy"] ?? "작업");
  if (job.action === "PHOTO_STAGE_JPG") return "JPG정리";
  if (job.payload?.only === "연출" || job.payload?.only === "프로필" || job.payload?.only === "인테리어") return `${job.payload.only}정리`;
  if (job.action === "PHOTO_SORT" || job.action === "PHOTO_CLASSIFY_WORK") return "분류";
  return "분류";
}

export function folderName(job: PhotoTaskJob): string {
  const raw = job.payload?.source_relative_path || job.payload?.source_folder || job.payload?.work_relative_path
    || job.payload?.jpgRoot?.folderName || (job.action === BRIDGE_FILE_ACTION ? job.payload?.source : undefined) || "촬영 폴더";
  return raw.split("/").at(-1) || raw;
}

export function readDismissedJobIds(): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DISMISSED_JOB_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is string => typeof value === "string" && Boolean(value)).slice(-MAX_DISMISSED_JOB_IDS);
  } catch {
    return [];
  }
}

export function persistDismissedJobIds(jobIds: string[]): void {
  try {
    window.localStorage.setItem(DISMISSED_JOB_STORAGE_KEY, JSON.stringify(jobIds.slice(-MAX_DISMISSED_JOB_IDS)));
  } catch {
    // 저장소가 차단된 환경에서도 현재 화면의 닫기 동작은 유지한다.
  }
}
