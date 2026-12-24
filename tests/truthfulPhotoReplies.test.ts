import { describe, expect, it } from "vitest";
import { resolveDeterministicResponse } from "@/lib/olivia/orchestrator/handleRequest";
import { buildOliviaRuntimeContext } from "@/lib/olivia/runtime/buildRuntimeContext";
import { mergeConversationMessages } from "@/lib/olivia/conversationTimeline";
import { scheduleRequestText, splitHomeEntries, summarizeNames } from "@/lib/olivia/desktop/homeSections";
import type { OliviaV2Message } from "@/lib/olivia/v2/types";

const runtime = buildOliviaRuntimeContext();
const reply = (message: string, surface?: Parameters<typeof resolveDeterministicResponse>[3]) => resolveDeterministicResponse(message, runtime, {} as any, surface)!;

describe("설정 카드만 여는 답변", () => {
  it.each([["셀렉 매칭해", "select_match"], ["사진 분류하자", "photo_classification"]])("%s: 카드를 열었을 뿐 시작하지 않았다고 말한다", (message, task) => {
    const result = reply(message);
    expect(result.uiActions).toEqual([expect.objectContaining({ type: "OPEN_CLIENT_TASK", task })]);
    expect(result.text).toContain("설정 카드를 열었어요");
    expect(result.text).toContain("아직 시작하지 않았어요");
    expect(result.text).not.toMatch(/시작했어요|시작할게요/);
  });

  it("카드를 열 수 없는 곳에서는 그 사실과 화면 링크를 준다", () => {
    const mobile = reply("셀렉 매칭해", { canOpenCards: false });
    expect(mobile.uiActions).toEqual([]);
    expect(mobile.text).toContain("열 수 없어요");
    expect(mobile.text).toContain("](/photo-sorting?mode=raw-match)");
    expect(reply("사진 분류하자", { canOpenCards: false, linkBase: "https://example.test" }).text).toContain("https://example.test/photo-sorting?mode=classification");
  });

  it("채팅을 다시 읽어도 진행 중인 설정 카드는 남는다", () => {
    const card = (state: "in_progress" | "done") => ({ type: "client_task" as const, flowId: "f", task: "select_match", state });
    const local = (state: "in_progress" | "done"): OliviaV2Message => ({ id: "response", role: "assistant", content: "", status: "complete", createdAt: "2026-12-24T00:00:00Z", blocks: [card(state)] });
    const server: OliviaV2Message = { id: "db", externalMessageId: "response", role: "assistant", content: "열었어요", status: "complete", createdAt: "2026-12-24T00:00:00Z", blocks: [{ type: "text", text: "열었어요" }] };
    const once = mergeConversationMessages([local("in_progress")], [server]);
    expect(mergeConversationMessages(once, [server])[0].blocks).toEqual([...server.blocks, card("in_progress")]);
    expect(mergeConversationMessages([local("done")], [server])[0].blocks).toEqual(server.blocks);
  });
});

describe("홈 섹션", () => {
  const NOW = Date.parse("2026-12-24T12:00:00+09:00");
  const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
  const entry = (id: string, kind: string, href: string, days = 1, projectId?: string) => ({ id, kind, href, level: "info" as const, title: id, createdAt: daysAgo(days), projectId });

  it("이어할 작업은 최근 14일 안에 움직인 것만 최근순으로 보여준다", () => {
    const { continueEntries } = splitHomeEntries({
      myTurn: [entry("old-customer", "waiting_customer", "/old", 15), entry("customer", "waiting_customer", "/new", 13)],
      recentActivity: [entry("yesterday", "backup", "/y", 1), entry("last-week", "backup", "/w", 7), { ...entry("undated", "backup", "/u"), createdAt: undefined }] as any,
    }, NOW);
    expect(continueEntries.map(({ id }) => id)).toEqual(["yesterday", "last-week", "customer"]);
  });

  it("대표님 확인은 같은 폴더를 한 번만 세고 30일 넘은 승인 대기는 뺀다", () => {
    const { confirmations } = splitHomeEntries({
      myTurn: [
        entry("a", "photo_first_approval", "/a", 1, "p1"), entry("a-again", "photo_first_approval", "/a?x", 1, "p1"),
        entry("old", "photo_first_approval", "/o", 31, "p2"), entry("month", "photo_first_approval", "/m", 29, "p3"),
        entry("old-classify", "photo_second_approval", "/c", 31, "p4"), entry("classify", "photo_second_approval", "/d", 29, "p5"),
      ],
      recentActivity: [],
    }, NOW);
    expect(confirmations.map(({ id }) => id)).toEqual(["a", "month", "classify"]);
  });

  it("이름은 3건만 적고 나머지는 건수로 줄인다", () => {
    expect(summarizeNames(["가", "나", "다", "라", "마"])).toBe("가 · 나 · 다 외 2건");
    expect(summarizeNames(["가", "나", "다"])).toBe("가 · 나 · 다");
  });

  it("대표님 확인에 있는 항목은 이어할 작업에 다시 나오지 않는다", () => {
    const { confirmations, continueEntries } = splitHomeEntries({
      myTurn: [entry("approve", "photo_first_approval", "/a"), entry("shoot", "workflow_blocked", "/b")],
      recentActivity: [entry("same-folder", "backup", "/a"), entry("same-run", "remote_job", "/b"), entry("other", "backup", "/c")] as any,
    }, NOW);
    expect(confirmations.map(({ id }) => id)).toEqual(["approve"]);
    expect(continueEntries.map(({ id }) => id)).toEqual(["shoot", "other"]);
  });

  it("일정 추가 문장은 등록 요청으로 보낸다", () => {
    expect(scheduleRequestText(" 내일 오후 3시 서울온안과 촬영 ")).toBe("내일 오후 3시 서울온안과 촬영 일정 등록해줘");
    expect(scheduleRequestText("내일 오후 3시 회의 등록해줘")).toBe("내일 오후 3시 회의 등록해줘");
    expect(scheduleRequestText("  ")).toBe("");
  });
});
