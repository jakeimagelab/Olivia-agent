import type { SupabaseClient } from "@supabase/supabase-js";
import type { OliviaMemoryRow, OliviaMemoryType } from "./types";

// olivia_agent_memory 테이블에 대한 얇은 데이터 접근 레이어 — lib/olivia/tools/*.ts와 같은 스타일.
// 이 테이블은 마이그레이션 파일(supabase/olivia-agent-memory-schema.sql)만 존재하고 원격에
// 자동 적용되지 않으므로, 테이블이 아직 없는 환경에서는 모든 함수가 조용히 빈 값을 돌려준다
// (throw하지 않음 — 배포 전 상태에서도 기존 도구/요청 흐름이 절대 깨지면 안 된다).
function isMissingTableError(error: { code?: string; message?: string } | null) {
  if (!error) return false;
  return error.code === "42P01" || error.code === "PGRST205" || /relation .* does not exist/i.test(error.message || "");
}

// listActiveMemories는 채팅 메시지마다(선택 매칭 트리거 포함) 실행되는 hot path다 — 마이그레이션이
// 아직 적용 안 된 환경에서는 매번 실패하는 Supabase 왕복을 그대로 기다리는 바람에 모든 메시지가
// 체감상 느려지는 사고가 있었다(2026-08-24). 한 번 "테이블 없음"을 확인하면 잠깐(60초) 동안은
// 다시 물어보지 않고 바로 빈 배열을 돌려준다 — 마이그레이션을 적용하면 재배포 없이도 1분 안에
// 다시 살아난다.
let tableMissingUntil = 0;
const TABLE_MISSING_RECHECK_MS = 60_000;
function markTableMissing() { tableMissingUntil = Date.now() + TABLE_MISSING_RECHECK_MS; }
function isTableKnownMissing() { return Date.now() < tableMissingUntil; }

// 이 함수는 create_quote 같은 기존(사전 테스트로 검증된) 도구 흐름 한가운데서 항상 먼저
// 호출된다 — 테이블이 없거나(마이그레이션 미적용) 예상 밖의 에러가 나도 기존 흐름을 절대
// 막으면 안 되므로, {error} 응답뿐 아니라 동기/비동기 throw까지 전부 여기서 삼키고 빈 배열을
// 돌려준다.
export async function listActiveMemories(
  db: SupabaseClient,
  input: { scopes?: string[]; memoryTypes?: OliviaMemoryType[]; turn?: { domains: readonly string[]; knownDomains: readonly string[] } } = {},
): Promise<OliviaMemoryRow[]> {
  if (isTableKnownMissing()) return [];
  try {
    let query = db.from("olivia_agent_memory").select("*").eq("is_active", true).order("priority", { ascending: false }).order("updated_at", { ascending: false });
    if (input.scopes?.length) query = query.in("scope", input.scopes);
    if (input.memoryTypes?.length) query = query.in("memory_type", input.memoryTypes);
    const { data, error } = await query;
    if (error) {
      if (isMissingTableError(error)) markTableMissing();
      else console.error("[OliviaMemory] listActiveMemories 실패", error);
      return [];
    }
    const rows = (data || []) as OliviaMemoryRow[];
    const { turn } = input;
    // 켜 둔 규칙은 빠짐없이 쓴다. 이번 말과 무관한 업무의 규칙만 뺀다.
    return turn?.domains.length
      ? rows.filter(({ scope }) => !scope || !turn.knownDomains.includes(scope) || turn.domains.includes(scope))
      : rows;
  } catch (error) {
    console.error("[OliviaMemory] listActiveMemories 예외", error);
    return [];
  }
}

export async function findMemoryByKeyScope(db: SupabaseClient, key: string, scope: string | null): Promise<OliviaMemoryRow | null> {
  if (isTableKnownMissing()) return null;
  try {
    let query = db.from("olivia_agent_memory").select("*").eq("key", key);
    query = scope ? query.eq("scope", scope) : query.is("scope", null);
    const { data, error } = await query.maybeSingle();
    if (error) {
      if (isMissingTableError(error)) markTableMissing();
      else console.error("[OliviaMemory] findMemoryByKeyScope 실패", error);
      return null;
    }
    return (data as OliviaMemoryRow) ?? null;
  } catch (error) {
    console.error("[OliviaMemory] findMemoryByKeyScope 예외", error);
    return null;
  }
}

export type CreateMemoryInput = {
  memoryType: OliviaMemoryType;
  key: string;
  value: Record<string, unknown>;
  scope?: string | null;
  priority?: number;
  source?: string | null;
  sourceMessageId?: string | null;
};

export async function createMemory(db: SupabaseClient, input: CreateMemoryInput): Promise<OliviaMemoryRow | null> {
  const { data, error } = await db.from("olivia_agent_memory").insert({
    memory_type: input.memoryType,
    key: input.key,
    value: input.value,
    scope: input.scope ?? null,
    priority: input.priority ?? 50,
    source: input.source ?? "user_teaching",
    source_message_id: input.sourceMessageId ?? null,
  }).select("*").single();
  if (error) {
    if (isMissingTableError(error)) throw new Error("Agent Memory 테이블이 아직 없어요. 관리자가 마이그레이션을 적용해야 합니다.");
    throw new Error(error.message || "업무 규칙 저장에 실패했어요.");
  }
  return data as OliviaMemoryRow;
}

export async function updateMemory(db: SupabaseClient, id: string, patch: Partial<{ value: Record<string, unknown>; priority: number; scope: string | null; isActive: boolean; memoryType: OliviaMemoryType }>): Promise<OliviaMemoryRow | null> {
  const payload: Record<string, unknown> = {};
  if (patch.value !== undefined) payload.value = patch.value;
  if (patch.priority !== undefined) payload.priority = patch.priority;
  if (patch.scope !== undefined) payload.scope = patch.scope;
  if (patch.isActive !== undefined) payload.is_active = patch.isActive;
  if (patch.memoryType !== undefined) payload.memory_type = patch.memoryType;
  const { data, error } = await db.from("olivia_agent_memory").update(payload).eq("id", id).select("*").single();
  if (error) {
    if (isMissingTableError(error)) throw new Error("Agent Memory 테이블이 아직 없어요. 관리자가 마이그레이션을 적용해야 합니다.");
    throw new Error(error.message || "업무 규칙 수정에 실패했어요.");
  }
  return data as OliviaMemoryRow;
}

/** 설정 화면의 목록. 꺼 둔 규칙까지 모두 주고, 읽지 못하면 빈 목록으로 숨기지 않고 알린다. */
export async function listAllMemories(db: SupabaseClient): Promise<OliviaMemoryRow[]> {
  const { data, error } = await db.from("olivia_agent_memory").select("*").order("created_at", { ascending: false });
  if (error) throw new Error("규칙을 불러오지 못했어요.");
  return (data ?? []) as OliviaMemoryRow[];
}

export async function findMemoryById(db: SupabaseClient, id: string): Promise<OliviaMemoryRow | null> {
  const { data, error } = await db.from("olivia_agent_memory").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error("규칙을 불러오지 못했어요.");
  return (data as OliviaMemoryRow) ?? null;
}

/** 화면에서 지운 규칙. 지운 행을 돌려줘 바로 되돌릴 수 있게 한다. */
export async function removeMemory(db: SupabaseClient, id: string): Promise<OliviaMemoryRow | null> {
  const { data, error } = await db.from("olivia_agent_memory").delete().eq("id", id).select("*").maybeSingle();
  if (error) throw new Error("규칙을 지우지 못했어요.");
  return (data as OliviaMemoryRow) ?? null;
}

export async function restoreMemory(db: SupabaseClient, row: Record<string, unknown>): Promise<OliviaMemoryRow> {
  const { data, error } = await db.from("olivia_agent_memory").insert(row).select("*").single();
  if (error) throw new Error(error.code === "23505" ? "같은 규칙이 이미 있어서 되돌리지 않았어요." : "규칙을 되돌리지 못했어요.");
  return data as OliviaMemoryRow;
}

// 요청서 14번 — 규칙 삭제는 기본적으로 soft delete(is_active=false)한다.
export async function deactivateMemory(db: SupabaseClient, id: string): Promise<void> {
  const { error } = await db.from("olivia_agent_memory").update({ is_active: false }).eq("id", id);
  if (error && !isMissingTableError(error)) throw new Error(error.message || "업무 규칙 비활성화에 실패했어요.");
}

// 요청서 21-22번 — 실제 Tool 실행이 이 규칙을 써서 성공/실패했을 때 카운트만 반영한다.
// confidence 자동 하향이나 자동 삭제는 하지 않는다(요구사항: 반복 실패해도 자동 삭제 금지).
export async function recordMemoryOutcome(db: SupabaseClient, id: string, outcome: { success: boolean }): Promise<void> {
  const { data } = await db.from("olivia_agent_memory").select("usage_count,success_count,failure_count").eq("id", id).maybeSingle();
  if (!data) return;
  await db.from("olivia_agent_memory").update({
    usage_count: (data.usage_count || 0) + 1,
    success_count: (data.success_count || 0) + (outcome.success ? 1 : 0),
    failure_count: (data.failure_count || 0) + (outcome.success ? 0 : 1),
  }).eq("id", id);
}
