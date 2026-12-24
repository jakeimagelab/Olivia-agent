import type { OliviaMessageBlock } from "@/lib/olivia/v2/types";
import type { BridgeChatChoice } from "./chatPhotoTask";

export const BRIDGE_REPLY_EXPRESSION = /^사진 작업 (선택|이어서) ([a-f0-9-]{36})(?: (\d+))?$/u;
export const BRIDGE_REPLY_POSITIVE = /^(?:네|예|응|ㅇㅇ|ㅇㅋ|좋아|확인|진행|진행해|해줘|전체로 진행|그대로 해)[.! ]*$/u;
export const BRIDGE_REPLY_DECLINE = /^(?:아니|아니요|취소|그만|하지 마|하지마|중지)[.! ]*$/u;
export const BRIDGE_REPLY_NUMBER = /^[1-9]\d?번?(?:으로)?$/u;

export type BridgeChoiceCardState = "pending" | "진행함" | "취소함" | "새 질문으로 바뀜";

/** 확인 카드가 이미 답한 것인지, 그 뒤 대화만 보고 정한다. 서버는 마지막 카드 하나만 받으므로 새 카드가 나오면 앞 카드는 닫힌다. */
export function bridgeChoiceCardState(
  choices: readonly BridgeChatChoice[],
  later: readonly { role: string; blocks: readonly OliviaMessageBlock[] }[],
): BridgeChoiceCardState {
  const textOf = (message: (typeof later)[number] | undefined) => message?.role === "user"
    ? message.blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n").trim() : "";
  // 버튼 대신 바로 다음 말로 답한 경우.
  const typed = textOf(later[0]);
  if (BRIDGE_REPLY_DECLINE.test(typed)) return "취소함";
  if (BRIDGE_REPLY_NUMBER.test(typed) && Number.parseInt(typed, 10) < choices.length
    || choices.length === 2 && BRIDGE_REPLY_POSITIVE.test(typed)) return "진행함";
  for (const message of later) {
    const text = textOf(message);
    if (choices.some(({ value }) => value === text)) return text.endsWith(" 0") ? "취소함" : "진행함";
    if (message.blocks.some(({ type }) => type === "bridge_photo_choices")) return "새 질문으로 바뀜";
  }
  return "pending";
}
