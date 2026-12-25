import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { memorySupabase } from "./helpers/memorySupabase";

const state = vi.hoisted(() => ({ db: null as any, admin: true }));
vi.mock("@/lib/passkey", () => ({ isAdminSession: () => state.admin }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => state.db }));

import { DELETE, PATCH } from "@/app/api/agent-memories/[id]/route";
import { GET, POST } from "@/app/api/agent-memories/route";
import { formatHermesMemoryBlock, toHermesMemoryEntry } from "@/lib/olivia/memory/format";
import { listActiveMemories } from "@/lib/olivia/memory/repository";
import { MAX_RULE_LENGTH, type MemoryRule } from "@/lib/olivia/memory/rules";
import { executeMemoryTool } from "@/lib/olivia/v2/toolExecutors/memory";

const ID = "00000000-0000-4000-8000-00000000000";
const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: `${ID}${n}`, memory_type: "business_rule", key: `rule_${n}`, value: { rule: `규칙 ${n}` }, scope: null, priority: 0, confidence: 1,
  source: "user_teaching", is_active: true, created_at: `2026-12-2${n}T00:00:00.000Z`, updated_at: `2026-12-2${n}T00:00:00.000Z`, ...over,
});
const request = (method: string, body?: unknown) => new NextRequest("http://localhost/api/agent-memories", { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const at = (id: string) => ({ params: Promise.resolve({ id }) });
const list = async () => (await (await GET(request("GET"))).json()).rules as MemoryRule[];
const chat = async () => (await listActiveMemories(state.db)).map(({ id }) => id);
const tool = (name: string, input: Record<string, unknown>) => executeMemoryTool(name, input, {} as never);
const table = () => state.db.tables.olivia_agent_memory as Array<Record<string, any>>;

beforeEach(() => {
  state.admin = true;
  const base = memorySupabase({ olivia_agent_memory: [row(1), row(2)] });
  // 실제 표가 스스로 채우는 기본값(켜짐, 만든 시각)을 흉내 낸다.
  state.db = { tables: base.tables, from: (table: string) => { const query = base.from(table); const insert = query.insert.bind(query); query.insert = (value) => insert({ is_active: true, created_at: "2026-12-25T00:00:00.000Z", ...value }); return query; } };
});

describe("올리비아 기억 화면과 채팅", () => {
  it("화면에서 추가한 규칙은 최근 것부터 보이고 채팅도 바로 쓴다", async () => {
    const response = await POST(request("POST", { text: "  견적서에는 부가세를   따로 적어 " }));
    const { rule } = await response.json();
    expect(rule).toMatchObject({ text: "견적서에는 부가세를 따로 적어", origin: "screen", active: true });
    expect(await chat()).toContain(rule.id);
    expect(formatHermesMemoryBlock((await listActiveMemories(state.db)).map(toHermesMemoryEntry))).toContain("견적서에는 부가세를 따로 적어");
  });

  it("채팅에서 가르친 규칙이 화면 목록에 채팅에서 생긴 것으로 보인다", async () => {
    await tool("save_agent_memory", { memoryType: "business_rule", key: "vat", value: JSON.stringify({ rule: "부가세 별도" }) });
    expect(await list()).toEqual(expect.arrayContaining([expect.objectContaining({ text: "부가세 별도", origin: "chat", active: true })]));
  });

  it("화면에서 끄거나 지운 규칙은 채팅이 쓰지 않고, 켜거나 되돌리면 다시 쓴다", async () => {
    expect((await PATCH(request("PATCH", { active: false }), at(`${ID}1`))).status).toBe(200);
    expect(await chat()).toEqual([`${ID}2`]);
    expect((await list()).find(({ id }) => id === `${ID}1`)).toMatchObject({ active: false });
    await PATCH(request("PATCH", { active: true }), at(`${ID}1`));
    expect(await chat()).toHaveLength(2);

    const { removed } = await (await DELETE(request("DELETE"), at(`${ID}2`))).json();
    expect(await chat()).toEqual([`${ID}1`]);
    expect((await POST(request("POST", { restore: removed }))).status).toBe(200);
    expect(table().find(({ id }) => id === `${ID}2`)).toMatchObject({ key: "rule_2", value: { rule: "규칙 2" }, source: "user_teaching", created_at: row(2).created_at });
  });

  it("화면에서 고친 문장을 채팅이 쓰고, 채팅에서 고친 문장이 화면에 보인다", async () => {
    await PATCH(request("PATCH", { text: "새 문장" }), at(`${ID}1`));
    expect(table()[0].value).toEqual({ rule: "새 문장" });
    await tool("update_agent_memory", { key: "rule_1", value: JSON.stringify({ rule: "채팅에서 고침" }) });
    expect((await list()).find(({ id }) => id === `${ID}1`)?.text).toBe("채팅에서 고침");
  });

  it("올리비아가 제안만 한 규칙은 꺼진 채로 보이고, 켜면 진짜 규칙이 된다", async () => {
    table().push(row(3, { memory_type: "rule_candidate", source: "hermes_proposal", value: { proposedType: "preference", proposedValue: { rule: "제안한 규칙" }, reason: "자주 고침" } }));
    expect((await list()).find(({ id }) => id === `${ID}3`)).toMatchObject({ text: "제안한 규칙", suggested: true, active: false });
    await PATCH(request("PATCH", { active: true }), at(`${ID}3`));
    expect(table()[2]).toMatchObject({ memory_type: "preference", value: { rule: "제안한 규칙" }, is_active: true });
  });

  it("빈 규칙과 너무 긴 규칙은 화면과 채팅 모두 받지 않는다", async () => {
    const long = "가".repeat(MAX_RULE_LENGTH + 1);
    for (const text of ["  ", long]) {
      expect((await POST(request("POST", { text }))).status).toBe(400);
      expect((await PATCH(request("PATCH", { text }), at(`${ID}1`))).status).toBe(400);
      await expect(tool("save_agent_memory", { memoryType: "business_rule", key: "x", value: JSON.stringify({ rule: text }) })).rejects.toThrow();
    }
    expect(table()).toHaveLength(2);
  });

  it("이미 지워진 규칙은 이유를 말하고, 관리자가 아니면 아무것도 하지 않는다", async () => {
    const gone = at(`${ID}9`);
    expect((await PATCH(request("PATCH", { active: false }), gone)).status).toBe(404);
    expect((await DELETE(request("DELETE"), gone)).status).toBe(404);
    state.admin = false;
    const responses = [await GET(request("GET")), await POST(request("POST", { text: "규칙" })), await PATCH(request("PATCH", { active: false }), at(`${ID}1`)), await DELETE(request("DELETE"), at(`${ID}1`))];
    expect(responses.map(({ status }) => status)).toEqual([401, 401, 401, 401]);
    expect(table()).toHaveLength(2);
  });
});
