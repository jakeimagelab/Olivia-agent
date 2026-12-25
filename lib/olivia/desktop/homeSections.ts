import { isStalePending } from "@/lib/photo-storage/notificationPolicy";
import type { StatusPanelData, StatusPanelEntry } from "@/lib/system-status/panelTypes";

/** NAS를 자동으로 다시 연결하지 못했다는 알림. */
export const NAS_ASK_KIND = "nas_reconnect";
const CONFIRMATION_KINDS = new Set(["photo_first_approval", "photo_second_approval", "approval", NAS_ASK_KIND]);
const PHOTO_APPROVAL_KINDS = new Set(["photo_first_approval", "photo_second_approval"]);
const CONTINUE_WINDOW_MS = 14 * 24 * 60 * 60_000;

const movedAt = (entry: StatusPanelEntry) => entry.createdAt ? new Date(entry.createdAt).getTime() : Number.NaN;

/** 대표님이 답해야 하는 항목. 홈의 대표님 확인에만 보여준다. */
export const isConfirmationEntry = (entry: Pick<StatusPanelEntry, "kind">) => CONFIRMATION_KINDS.has(entry.kind);

/** 같은 항목으로 볼 열쇠. 같은 촬영 폴더는 제목이 달라도 하나로 본다. */
function entryKeys(entry: StatusPanelEntry) {
  return [entry.id, entry.projectId ? `project:${entry.projectId}` : "", `${entry.title}|${entry.href ?? ""}`].filter(Boolean);
}

function dedupe(entries: StatusPanelEntry[], seen: Set<string>) {
  return entries.filter((entry) => {
    const keys = entryKeys(entry);
    if (keys.some((key) => seen.has(key))) return false;
    for (const key of keys) seen.add(key);
    return true;
  });
}

/**
 * 대표님 확인에는 승인이 필요한 것만 넣는다. 30일 넘게 그대로인 승인 대기는 채팅에서 따로 묶어 묻는다.
 * 이어할 작업에는 최근 14일 안에 움직인 나머지를 최근순으로 넣고, 대표님 확인에 있는 것은 뺀다.
 */
export function splitHomeEntries(panel: Pick<StatusPanelData, "myTurn" | "recentActivity"> | null, nowMs = Date.now()): {
  confirmations: StatusPanelEntry[];
  continueEntries: StatusPanelEntry[];
} {
  const seen = new Set<string>();
  const confirmations = dedupe((panel?.myTurn ?? []).filter((entry) => (
    isConfirmationEntry(entry) && !(PHOTO_APPROVAL_KINDS.has(entry.kind) && isStalePending(entry.createdAt, nowMs))
  )), seen);
  const confirmedHrefs = new Set(confirmations.map(({ href }) => href));
  const recent = [...(panel?.myTurn ?? []), ...(panel?.recentActivity ?? [])]
    .filter((entry) => entry.href && !isConfirmationEntry(entry) && !confirmedHrefs.has(entry.href) && movedAt(entry) >= nowMs - CONTINUE_WINDOW_MS)
    .sort((left, right) => movedAt(right) - movedAt(left));
  const hrefs = new Set<string>();
  const continueEntries = dedupe(recent, seen).filter(({ href }) => !hrefs.has(href!) && hrefs.add(href!));
  return { confirmations, continueEntries };
}

/** 이름이 많으면 앞의 3건만 적고 나머지는 건수로 줄인다. */
export function summarizeNames(names: string[], limit = 3) {
  return `${names.slice(0, limit).join(" · ")}${names.length > limit ? ` 외 ${names.length - limit}건` : ""}`;
}

/** 추가 입력칸 문장을 채팅의 일정 등록 요청으로 만든다. */
export function scheduleRequestText(value: string) {
  const text = value.trim();
  if (!text) return "";
  return /(?:등록|추가|잡아)(?:\s*해)?\s*(?:줘|주세요)?[.!]*$/u.test(text) ? text : `${text} 일정 등록해줘`;
}
