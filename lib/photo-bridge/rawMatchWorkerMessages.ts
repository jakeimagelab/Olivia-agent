export const RAW_LOCAL_WORKER_OFFLINE = "이 폴더는 NAS에 없어 Mac Studio에서 실행할 수 없어요. 맥북 Olivia Worker를 켜 주세요.";
export const RAW_STUDIO_WORKER_OFFLINE = "Mac Studio의 Olivia Worker를 켜 주세요.";
export const RAW_NAS_DISCONNECTED = "Mac Studio에서 NAS를 연결해 주세요.";

export function rawMatchUnavailable(reason: string) {
  return "실행할 수 없어요: " + reason;
}

export function rawCopyRegistrationMessage(status: string) {
  if (status === "QUEUED") return "RAW 복사를 대기열에 등록했어요.";
  if (status === "RUNNING") return "RAW 복사를 시작했어요.";
}
