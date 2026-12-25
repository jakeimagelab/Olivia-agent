import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import vercel from "../vercel.json";
import { runHermesChat } from "@/lib/hermes/client";
import { buildHermesSystemPrompt } from "@/lib/hermes/systemPrompt";
import { requestHermesText } from "@/lib/hermes/text";
import { currentHermesUsage, trackHermesUsage } from "@/lib/hermes/usage";
import { mentionsPhotoWork } from "@/lib/olivia/capabilities/photoTaskKeywords";
import { readTodayHermesCalls } from "@/lib/system-status/hermesUsage";
import { buildSelfCheckReport } from "@/lib/system-status/selfCheckReport";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("Hermes usage per chat turn", () => {
  it("counts every request of the turn, also failed ones, and what was sent", async () => {
    vi.stubEnv("HERMES_BASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("HERMES_API_KEY", "secret");
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      sent.push(String(init.body));
      if (url.endsWith("/olivia/quote-reader")) return Response.json({ content: "ok" });
      throw new TypeError("connection refused");
    }));
    const usage = await trackHermesUsage(async () => {
      await requestHermesText({ instructions: "판독", text: "본문" });
      await runHermesChat({ message: "안녕" }).catch(() => undefined);
      return currentHermesUsage();
    });
    expect(usage).toEqual({ calls: 2, sentChars: sent.join("").length });
    expect(currentHermesUsage()).toBeUndefined();
  });

  it("sends at most six recent messages and the last work note", async () => {
    vi.stubEnv("HERMES_BASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("HERMES_API_KEY", "secret");
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => { throw new TypeError("stop"); });
    vi.stubGlobal("fetch", fetchMock);
    await runHermesChat({ message: "지금", history: Array.from({ length: 12 }, (_, index) => ({ role: "user" as const, content: `${index}` })) }).catch(() => undefined);
    const { messages } = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(messages.slice(1).map(({ content }: { content: string }) => content)).toEqual(["5", "6", "7", "8", "9", "10", "11", "지금"]);
  });

  it("leaves empty values out of the runtime context but keeps false and 0", () => {
    const prompt = buildHermesSystemPrompt("id", {
      revision: 0, recentActions: [], canEdit: false, brand: "", activeClientId: undefined,
      activeResource: { type: "quote", id: "q1", title: undefined }, activeProject: { id: undefined }, today: "2026-12-26",
    });
    const context = JSON.parse(/Runtime Context: (\{.*\})/u.exec(prompt)![1]);
    expect(context).toEqual({ revision: 0, canEdit: false, activeResource: { type: "quote", id: "q1" }, today: "2026-12-26" });
  });
});

describe("Hermes calls today in the status panel", () => {
  const db = (result: { data: unknown; error: unknown }, seen: unknown[][] = []) => {
    const query = { then: (done: (value: unknown) => unknown) => Promise.resolve(result).then(done) } as Record<string, unknown>;
    for (const name of ["select", "eq", "gte", "gt"]) query[name] = (...args: unknown[]) => { seen.push([name, ...args]); return query; };
    return { from: () => query } as unknown as SupabaseClient;
  };
  const hermesRow = (hermesCallsToday: number | null) => buildSelfCheckReport({ worker: null, tunnel: { checked: true, online: true }, hermesCallsToday })
    .items.find(({ id }) => id === "hermes")!.state;

  it("adds up the calls since midnight in Korea", async () => {
    const seen: unknown[][] = [];
    // 한국 시간 12월 27일 오전 1시.
    expect(await readTodayHermesCalls(db({ data: [{ calls: 2 }, { calls: 1 }], error: null }, seen), new Date("2026-12-26T16:00:00Z"))).toBe(3);
    expect(seen).toContainEqual(["gte", "created_at", "2026-12-26T15:00:00.000Z"]);
  });

  it("shows the count, and nothing when it could not be read", async () => {
    expect(await readTodayHermesCalls(db({ data: null, error: { message: "down" } }))).toBeNull();
    expect(hermesRow(12)).toBe("응답함 · 오늘 호출 12회");
    expect(hermesRow(null)).toBe("응답함");
  });
});

describe("When Hermes is used", () => {
  it.each(["사진", "JPG", "RAW", "로우", "매칭", "정리", "분류", "씬", "리사이즈", "보정", "T컷", "파일명", "폴더", "브릿지", "셀렉", "별점", "컬러 라벨", "별 5개", "ㄱㅁㅈ 매칭", "고객이 고른 거 불러와"])(
    "treats %s as possible photo work", (word) => { expect(mentionsPhotoWork(`벨라비타 ${word} 해줘`)).toBe(true); });
  it.each(["내일 오후 3시 미팅", "글로리의원 견적서 열어줘", "안녕", "이번 달 매출 알려줘"])(
    "does not treat %s as photo work", (message) => { expect(mentionsPhotoWork(message)).toBe(false); });

  it("no longer runs the daily idea and the weekly report by itself", () => {
    const paths = vercel.crons.map(({ path }) => path);
    expect(paths).toHaveLength(17);
    expect(paths).not.toContain("/api/cron/daily-ideas");
    expect(paths).not.toContain("/api/cron/weekly-report");
  });
});
