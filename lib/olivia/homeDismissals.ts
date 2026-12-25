import type { SupabaseClient } from "@supabase/supabase-js";
import { createEventDeduplicationKey, emitOliviaEvent } from "./events";

/**
 * 홈의 확인 목록에서 뺀 항목. 일정·메일·승인 자체는 지우거나 바꾸지 않는다.
 * `not_…`은 대표님이 버튼으로 닫은 것, 나머지는 오래돼서 자동으로 뺀 것이다.
 */
export type HomeDismissalKind = "schedule.not_done" | "mailing.not_sending" | "mailing.stale" | "approval.expired" | "nas.reconnect_failed";

/** 날짜까지 함께 적으면, 일정을 옮기거나 메일을 고쳤을 때 다시 나온다. */
const dismissalKey = (kind: HomeDismissalKind, id: string, date?: string) => createEventDeduplicationKey(kind, id, date?.slice(0, 10));

export async function dismissHomeItem(db: SupabaseClient, kind: HomeDismissalKind, item: { id: string; date?: string }): Promise<void> {
  await emitOliviaEvent(db, {
    eventType: kind, eventSource: "home_confirm_list", actorType: "admin",
    payload: { itemId: item.id }, deduplicationKey: dismissalKey(kind, item.id, item.date),
  });
}

/** 방금 뺀 항목을 되돌린다. 다음 조회부터 확인 목록에 다시 나온다. */
export async function restoreHomeItem(db: SupabaseClient, kind: HomeDismissalKind, item: { id: string; date?: string }): Promise<void> {
  const { error } = await db.from("olivia_events").delete().eq("deduplication_key", dismissalKey(kind, item.id, item.date));
  if (error) throw new Error(`확인 목록 되돌리기 실패: ${error.message}`);
}

/** 여러 건을 한 번에 뺀다. 다른 창이 먼저 뺐으면 전부 저장되지 않고 오류가 난다. */
export async function dismissHomeItems(db: SupabaseClient, kind: HomeDismissalKind, items: Array<{ id: string; date?: string }>, actorType: "admin" | "system"): Promise<void> {
  if (!items.length) return;
  const { error } = await db.from("olivia_events").insert(items.map(({ id, date }) => ({
    event_type: kind, event_source: "home_confirm_list", actor_type: actorType,
    payload: { itemId: id }, deduplication_key: dismissalKey(kind, id, date),
  })));
  if (error) throw new Error(`확인 목록 정리 저장 실패: ${error.message}`);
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
