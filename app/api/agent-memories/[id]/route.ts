import { NextRequest, NextResponse } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";
import { findMemoryById, removeMemory, updateMemory } from "@/lib/olivia/memory/repository";
import { approvedRulePatch, editedRuleValue, requireRuleText, toMemoryRule } from "@/lib/olivia/memory/rules";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

const reply = (error: string, status: number) => NextResponse.json({ ok: false, error }, { status });
const reasonOf = (error: unknown) => error instanceof Error ? error.message : "처리하지 못했어요.";
const isId = (id: string) => /^[0-9a-f-]{36}$/iu.test(id);
const GONE = "이미 지워진 규칙이에요.";

/** 규칙 문장을 고치거나 켜고 끈다. */
export async function PATCH(req: NextRequest, { params }: RouteContext) {
  if (!isAdminSession(req)) return reply("관리자 로그인이 필요합니다.", 401);
  const { id } = await params;
  const body = await req.json().catch(() => null) as { text?: unknown; active?: unknown } | null;
  if (!isId(id) || (body?.text === undefined && typeof body?.active !== "boolean")) return reply("바꿀 내용을 확인해 주세요.", 400);
  let text: string | undefined;
  try { if (body.text !== undefined) text = requireRuleText(body.text); } catch (error) { return reply(reasonOf(error), 400); }
  try {
    const db = getSupabaseAdmin();
    const row = await findMemoryById(db, id);
    if (!row) return reply(GONE, 404);
    const value = text === undefined ? row.value : editedRuleValue(row, text);
    const patch = body.active === true && row.memory_type === "rule_candidate"
      ? approvedRulePatch({ value })
      : { ...(text === undefined ? {} : { value }), ...(typeof body.active === "boolean" ? { isActive: body.active } : {}) };
    const saved = await updateMemory(db, id, patch);
    return saved ? NextResponse.json({ ok: true, rule: toMemoryRule(saved) }) : reply(GONE, 404);
  } catch (error) { return reply(reasonOf(error), 500); }
}

/** 규칙을 지운다. 되돌릴 수 있게 지운 값을 돌려준다. */
export async function DELETE(req: NextRequest, { params }: RouteContext) {
  if (!isAdminSession(req)) return reply("관리자 로그인이 필요합니다.", 401);
  const { id } = await params;
  if (!isId(id)) return reply("지울 규칙을 확인해 주세요.", 400);
  try {
    const removed = await removeMemory(getSupabaseAdmin(), id);
    return removed ? NextResponse.json({ ok: true, removed }) : reply(GONE, 404);
  } catch (error) { return reply(reasonOf(error), 500); }
}
