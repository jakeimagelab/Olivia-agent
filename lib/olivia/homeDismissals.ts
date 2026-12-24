import type { SupabaseClient } from "@supabase/supabase-js";
import { createEventDeduplicationKey, emitOliviaEvent } from "./events";

/** 대표님이 홈의 확인 목록에서 "안 했음"·"안 보냄"으로 닫은 항목. 일정과 메일 자체는 지우거나 바꾸지 않는다. */
export type HomeDismissalKind = "schedule.not_done" | "mailing.not_sending";

/** 일정은 날짜까지 함께 적어, 다른 날로 옮기면 다시 물어본다. */
const dismissalKey = (kind: HomeDismissalKind, id: string, date?: string) => createEventDeduplicationKey(kind, id, date?.slice(0, 10));

export async function dismissHomeItem(db: SupabaseClient, kind: HomeDismissalKind, item: { id: string; date?: string }): Promise<void> {
  await emitOliviaEvent(db, {
    eventType: kind, eventSource: "home_confirm_list", actorType: "admin",
    payload: { itemId: item.id }, deduplicationKey: dismissalKey(kind, item.id, item.date),
  });
}

/** 이미 닫은 항목을 뺀 나머지. */
export async function withoutDismissed<T extends { id: string; date?: string }>(db: SupabaseClient, kind: HomeDismissalKind, items: T[]): Promise<T[]> {
  if (!items.length) return items;
  const keyOf = ({ id, date }: T) => dismissalKey(kind, id, date);
  const { data, error } = await db.from("olivia_events").select("deduplication_key").in("deduplication_key", items.map(keyOf));
  if (error) throw new Error(`닫은 항목 조회 실패: ${error.message}`);
  const dismissed = new Set((data ?? []).map(({ deduplication_key }) => String(deduplication_key)));
  return items.filter((item) => !dismissed.has(keyOf(item)));
}
