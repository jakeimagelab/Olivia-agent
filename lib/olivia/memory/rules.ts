import { formatMemoryForUser } from "./format";
import { OLIVIA_MEMORY_TYPES, OLIVIA_PROMOTABLE_MEMORY_TYPES, type OliviaMemoryRow, type OliviaMemoryType } from "./types";

// 채팅 도구와 설정 화면이 함께 쓰는 규칙 검증. 한쪽에서만 통과하는 규칙이 생기지 않게 한다.
export const MAX_RULE_LENGTH = 500;

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function requireMemoryType(value: unknown): OliviaMemoryType {
  if (!OLIVIA_MEMORY_TYPES.includes(value as OliviaMemoryType)) throw new Error("지원하지 않는 규칙 종류예요.");
  return value as OliviaMemoryType;
}

export function requireMemoryKey(value: unknown, message = "규칙을 식별할 key가 필요해요."): string {
  const key = typeof value === "string" ? value.trim() : "";
  if (!key) throw new Error(message);
  return key;
}

export function requireMemoryValue(value: unknown): Record<string, unknown> {
  if (!isRecord(value) || !Object.keys(value).length) throw new Error("규칙 내용을 이해하지 못했어요.");
  if ("rule" in value) return { ...value, rule: requireRuleText(value.rule) };
  return value;
}

export function parseMemoryValue(json: string): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(json); } catch { throw new Error("규칙 내용을 이해하지 못했어요."); }
  return requireMemoryValue(value);
}

/** 화면에서 적은 규칙 한 문장. */
export function requireRuleText(value: unknown): string {
  const text = typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
  if (!text) throw new Error("규칙 내용을 적어 주세요.");
  if (text.length > MAX_RULE_LENGTH) throw new Error(`규칙은 ${MAX_RULE_LENGTH}자까지 적을 수 있어요.`);
  return text;
}

/** 채팅이 규칙을 고칠 때 남은 옛 문장과 새 내용이 어긋나지 않게 합친다. */
export function mergeMemoryValue(existing: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  if (typeof existing.rule === "string") {
    if (typeof patch.rule !== "string") throw new Error('이 규칙은 문장으로 저장돼 있어요. value에 {"rule":"바뀐 규칙 전체 문장"}을 넣어 주세요.');
    return patch;
  }
  const { sourceText: _oldSentence, ...rest } = existing;
  return { ...rest, ...patch };
}

/** 제안된 규칙을 실제 규칙으로 바꾸는 값. 채팅 승인과 화면에서 켜기가 같이 쓴다. */
export function approvedRulePatch(row: Pick<OliviaMemoryRow, "value">): { memoryType: OliviaMemoryType; value: Record<string, unknown>; isActive: true } {
  const { proposedType, proposedValue } = row.value as { proposedType?: OliviaMemoryType; proposedValue?: Record<string, unknown> };
  if (!proposedType || !OLIVIA_PROMOTABLE_MEMORY_TYPES.includes(proposedType)) throw new Error("규칙 후보 내용이 올바르지 않아요.");
  return { memoryType: proposedType, value: proposedValue ?? {}, isActive: true };
}

/** 화면에서 문장을 고친 값. 옛 세부 값이 새 문장과 어긋나지 않게 문장만 남긴다. */
export function editedRuleValue(row: Pick<OliviaMemoryRow, "memory_type" | "value">, text: string): Record<string, unknown> {
  return row.memory_type === "rule_candidate" ? { ...row.value, proposedValue: { rule: text } } : { rule: text };
}

export type MemoryOrigin = "chat" | "screen" | "basic" | "suggested";
export type MemoryRule = {
  id: string;
  text: string;
  origin: MemoryOrigin;
  /** 채팅이 지금 실제로 쓰는 규칙인지. 제안 단계의 규칙은 켤 때까지 쓰지 않는다. */
  active: boolean;
  suggested: boolean;
  createdAt: string;
};

export const MEMORY_ORIGIN_LABEL: Record<MemoryOrigin, string> = { chat: "채팅", screen: "화면", basic: "처음부터 있던 규칙", suggested: "올리비아 제안" };

export function toMemoryRule(row: OliviaMemoryRow): MemoryRule {
  const suggested = row.memory_type === "rule_candidate";
  const proposed = suggested && isRecord(row.value.proposedValue) ? row.value.proposedValue : null;
  return {
    id: row.id,
    text: formatMemoryForUser(proposed ? { ...row, memory_type: "preference", value: proposed } : row),
    origin: row.source === "screen" ? "screen" : row.source === "seed" ? "basic" : row.source === "hermes_proposal" ? "suggested" : "chat",
    active: row.is_active && !suggested,
    suggested,
    createdAt: row.created_at,
  };
}

const RESTORABLE = ["id", "memory_type", "key", "value", "scope", "priority", "confidence", "source", "source_message_id", "usage_count", "success_count", "failure_count", "is_active", "created_at"] as const;

/** [되돌리기]로 돌아온 행. 지울 때 서버가 준 값만 받고 다시 검증한다. */
export function restorableMemoryRow(input: unknown): Record<string, unknown> {
  if (!isRecord(input) || typeof input.id !== "string" || !/^[0-9a-f-]{36}$/iu.test(input.id)) throw new Error("되돌릴 규칙을 확인하지 못했어요.");
  requireMemoryType(input.memory_type);
  requireMemoryKey(input.key);
  requireMemoryValue(input.value);
  return Object.fromEntries(RESTORABLE.filter((column) => input[column] !== undefined).map((column) => [column, input[column]]));
}
