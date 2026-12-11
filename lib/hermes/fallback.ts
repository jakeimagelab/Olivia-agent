import { checkHermesHealth } from "./client";

export const HERMES_OFFLINE_NOTICE = "맥 스튜디오 Hermes가 꺼져 있어 기본 규칙으로 처리했어요.";

export async function hermesRulesNotice(reason: string) {
  const health = await checkHermesHealth();
  return {
    notice: health.checked && !health.online ? HERMES_OFFLINE_NOTICE : `Hermes 판독에 실패해 기본 규칙으로 처리했어요. (${reason})`,
    health: health.online ? "online" as const : health.checked ? "offline" as const : "unchecked" as const,
  };
}

export async function hermesRequestFailureNotice() {
  const health = await checkHermesHealth();
  return health.checked && !health.online
    ? "맥 스튜디오 Hermes에 연결하지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요."
    : "Hermes가 이 요청에 응답하지 못했어요. 다시 시도해 주세요.";
}
