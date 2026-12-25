import { create } from "zustand";

const DAY_MS = 86_400_000;
const seoulDay = (value: Date) => value.toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });

/** 날짜가 바뀌는 자리에 넣을 구분선. 앞 메시지와 같은 날이면 넣지 않는다. */
export function chatDateLabel(createdAt: string | undefined, previousAt: string | undefined, now = new Date()) {
  const date = createdAt ? new Date(createdAt) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  const day = seoulDay(date);
  if (previousAt && seoulDay(new Date(previousAt)) === day) return "";
  if (day === seoulDay(new Date(now.getTime() - DAY_MS))) return "어제";
  return new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "long" }).format(date);
}

export const NAS_NOTICE_TEXT = {
  lost: "맥스튜디오에 NAS가 연결돼 있지 않아요. 지금은 RAW 매칭과 JPG정리를 할 수 없어요.",
  back: "✓ NAS가 다시 연결됐어요",
} as const;

/** anchorId: 이 안내가 나온 자리 바로 앞의 메시지. 대화가 이어져도 안내가 따라 내려가지 않는다. */
export type NasNotice = { state: keyof typeof NAS_NOTICE_TEXT; anchorId: string | null; at: number };

const STORAGE_KEY = "olivia.mobile.nas-notice.v1";
export const useNasNoticeStore = create<{ notice: NasNotice | null }>(() => ({ notice: null }));

/** 워커가 보고한 값이 바뀐 순간에만 안내를 바꾼다. 모르는 상태에서는 아무 말도 하지 않는다. */
export function nextNasNotice(current: NasNotice | null, tone: string, anchorId: string | null, now = Date.now()): NasNotice | null {
  if (tone === "error") return current?.state === "lost" ? current : { state: "lost", anchorId, at: now };
  if (tone === "ok" && current?.state === "lost") return { state: "back", anchorId, at: now };
  return current?.state === "back" && now - current.at > DAY_MS ? null : current;
}

export function readNasNotice(): NasNotice | null {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null") as NasNotice | null;
    return value && value.state in NAS_NOTICE_TEXT && typeof value.at === "number" ? value : null;
  } catch { return null; }
}

export function setNasNotice(notice: NasNotice | null) {
  if (notice === useNasNoticeStore.getState().notice) return;
  useNasNoticeStore.setState({ notice });
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(notice)); }
  catch (error) { console.warn("[mobile] NAS 안내를 기억하지 못했습니다.", error); }
}
