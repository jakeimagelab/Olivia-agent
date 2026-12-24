import type { StatusPanelData, StatusPanelEntry } from "@/lib/system-status/panelTypes";

const CONFIRMATION_KINDS = new Set(["photo_first_approval", "photo_second_approval", "approval"]);

/**
 * 대표님 확인에는 승인이 필요한 것만, 이어할 작업에는 나머지만 넣는다.
 * 같은 항목이나 같은 화면으로 가는 항목이 두 곳에 함께 나오지 않는다.
 */
export function splitHomeEntries(panel: Pick<StatusPanelData, "myTurn" | "recentActivity"> | null): {
  confirmations: StatusPanelEntry[];
  continueEntries: StatusPanelEntry[];
} {
  const confirmations = (panel?.myTurn ?? []).filter(({ kind }) => CONFIRMATION_KINDS.has(kind));
  const seen = new Set(confirmations.flatMap(({ id, href }) => href ? [id, href] : [id]));
  const continueEntries: StatusPanelEntry[] = [];
  for (const entry of [...(panel?.myTurn ?? []), ...(panel?.recentActivity ?? [])]) {
    if (!entry.href || seen.has(entry.id) || seen.has(entry.href)) continue;
    seen.add(entry.id).add(entry.href);
    continueEntries.push(entry);
  }
  return { confirmations, continueEntries };
}

/** 추가 입력칸 문장을 채팅의 일정 등록 요청으로 만든다. */
export function scheduleRequestText(value: string) {
  const text = value.trim();
  if (!text) return "";
  return /(?:등록|추가|잡아)(?:\s*해)?\s*(?:줘|주세요)?[.!]*$/u.test(text) ? text : `${text} 일정 등록해줘`;
}
