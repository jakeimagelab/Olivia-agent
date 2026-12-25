import { NextRequest, NextResponse } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";
import { createMemory, listAllMemories, restoreMemory } from "@/lib/olivia/memory/repository";
import { requireRuleText, restorableMemoryRow, toMemoryRule } from "@/lib/olivia/memory/rules";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const unauthorized = () => NextResponse.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
const failed = (error: unknown, status: number) => NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "처리하지 못했어요." }, { status });

/** 올리비아가 기억하는 규칙 전체. 채팅이 쓰는 것과 같은 표를 읽는다. */
export async function GET(req: NextRequest) {
  if (!isAdminSession(req)) return unauthorized();
  try {
    const rows = await listAllMemories(getSupabaseAdmin());
    return NextResponse.json({ ok: true, rules: rows.map(toMemoryRule) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return failed(error, 500); }
}

/** 규칙 추가. 방금 지운 규칙을 되돌릴 때는 지울 때 받은 값을 restore로 보낸다. */
export async function POST(req: NextRequest) {
  if (!isAdminSession(req)) return unauthorized();
  const body = await req.json().catch(() => null) as { text?: unknown; restore?: unknown } | null;
  let restore: Record<string, unknown> | null = null;
  let text = "";
  try {
    if (body?.restore) restore = restorableMemoryRow(body.restore);
    else text = requireRuleText(body?.text);
  } catch (error) { return failed(error, 400); }
  try {
    const db = getSupabaseAdmin();
    const row = restore
      ? await restoreMemory(db, restore)
      : await createMemory(db, { memoryType: "business_rule", key: `screen_${crypto.randomUUID()}`, value: { rule: text }, source: "screen" });
    if (!row) throw new Error("규칙을 저장하지 못했어요.");
    return NextResponse.json({ ok: true, rule: toMemoryRule(row) });
  } catch (error) { return failed(error, 500); }
}
