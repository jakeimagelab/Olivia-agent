import type { SupabaseClient } from "@supabase/supabase-js";

/** 오늘(한국 시간) 채팅에서 헤르메스를 부른 횟수. 읽지 못하면 0이 아니라 null이다. */
export async function readTodayHermesCalls(db: SupabaseClient, now = new Date()): Promise<number | null> {
  const today = now.toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });
  const { data, error } = await db.from("olivia_chat_messages")
    .select("calls:metadata->hermesUsage->calls")
    .eq("role", "assistant")
    .gte("created_at", new Date(`${today}T00:00:00+09:00`).toISOString())
    .gt("metadata->hermesUsage->calls", 0);
  if (error) {
    console.warn("[system-status] 헤르메스 호출 수 조회 실패", error.message);
    return null;
  }
  return (data as { calls: unknown }[]).reduce((sum, { calls }) => sum + (typeof calls === "number" ? calls : 0), 0);
}
