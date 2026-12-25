import { BRIDGE_RAW_CHECKED_ACTION } from "@/lib/selectMatch/bridgeRawCopyTypes";

/** 확인 목록에 남은 촬영 폴더가 이미 정리됐는지 워커에서 보는 작업. */
export const PHOTO_CHECK_RESULTS_ACTION = "PHOTO_CHECK_RESULTS";

/** NAS를 지금 한 번 다시 연결하는 작업과, 맥스튜디오 상태를 지금 다시 점검하는 작업. */
export const NAS_RECONNECT_ACTION = "NAS_RECONNECT";
export const SELF_CHECK_ACTION = "SELF_CHECK";

/** 화면이 폴더·상태를 읽으려고 스스로 보내는 작업. 대표님이 시킨 일이 아니라 목록·배지에 넣지 않는다. */
export const INTERNAL_REMOTE_JOB_ACTIONS: readonly string[] = [
  "PING", "COPY_TEST", "LIST_FOLDER", "PERSON_SELECT_LIST_FOLDER", "PHOTO_CHECK_WORK_FOLDER",
  "PHOTO_THUMBS", "PHOTO_XMP_RATINGS", PHOTO_CHECK_RESULTS_ACTION,
  NAS_RECONNECT_ACTION, SELF_CHECK_ACTION,
];
/** RAW 작업 중 미리 확인·폴더 열기는 조회이고, 복사·이동만 실제 작업이다. */
const INTERNAL_RAW_MODES = ["preview", "open"];

export function isInternalRemoteJob(job: { action?: string | null; payload?: unknown }): boolean {
  if (INTERNAL_REMOTE_JOB_ACTIONS.includes(job.action ?? "")) return true;
  const mode = (job.payload as { mode?: unknown } | null | undefined)?.mode;
  return job.action === BRIDGE_RAW_CHECKED_ACTION && INTERNAL_RAW_MODES.includes(String(mode));
}

/** 조회 개수 안에서 조회성 작업이 실제 작업을 밀어내지 않게 DB에서부터 뺀다. */
export const INTERNAL_ACTIONS_DB_LIST = `(${INTERNAL_REMOTE_JOB_ACTIONS.join(",")})`;
export const EXCLUDE_INTERNAL_RAW_FILTER = `action.neq.${BRIDGE_RAW_CHECKED_ACTION},payload->>mode.not.in.(${INTERNAL_RAW_MODES.join(",")})`;
