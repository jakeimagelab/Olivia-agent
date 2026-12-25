import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OliviaStreamEvent, OliviaToolResult } from "@/lib/olivia/v2/types";

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  hermes: vi.fn(),
  interpretPhoto: vi.fn(),
  saveMessage: vi.fn(),
  history: vi.fn(),
  memories: vi.fn(),
  conversation: vi.fn(),
}));

vi.mock("@/lib/passkey", () => ({ isAdminSession: () => true }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => ({
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mocks.conversation() ?? null }) }) }) }),
}) }));
vi.mock("@/lib/assistant/owners/service", () => ({ ensurePrimaryAssistantOwner: async () => ({ id: "owner" }) }));
vi.mock("@/lib/assistant/conversations/service", () => ({
  getOrCreateAssistantConversation: async () => ({ id: "conversation" }),
  listAssistantMessages: mocks.history,
  saveAssistantMessage: mocks.saveMessage,
}));
vi.mock("@/lib/olivia/memory/repository", () => ({ listActiveMemories: mocks.memories }));
vi.mock("@/lib/olivia/v2/toolExecutor", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/olivia/v2/toolExecutor")>(),
  executeAgentTool: mocks.execute,
}));
vi.mock("@/lib/olivia/v2/stream/bridgePhotoInterpretation", () => ({ interpretBridgePhotoTurn: mocks.interpretPhoto }));
vi.mock("@/lib/olivia/v2/toolExecutors/bridgePhotoFolders", () => ({ recentBridgePhotoFolders: async () => [] }));
vi.mock("@/lib/olivia/v2/stream/hermesTurn", () => ({ runHermesTurn: mocks.hermes }));

import { parseCalendarRequest } from "@/lib/olivia/v2/stream/calendarRegistration";
import { handleOliviaStreamPost } from "@/lib/olivia/v2/stream/streamRoute";

function parseDirectCalendarRegistration(message: string, today: string) {
  const parsed = parseCalendarRequest(message, today);
  return parsed?.kind === "register" ? parsed.appointments : undefined;
}

const request = "12월 20일 오후 3시 행사 촬영 등록,\n24일 오후 4시 준비 미팅 등록,";
const appointments = [
  { date: "2026-12-20", time: "15:00", title: "행사 촬영", location: null },
  { date: "2026-12-24", time: "16:00", title: "준비 미팅", location: null },
];

describe("Chat calendar registration parsing", () => {
  it("inherits the explicit month and 24-hour times in the same request", () => {
    expect(parseDirectCalendarRegistration(request, "2026-12-12")).toEqual(appointments);
  });

  it("handles an explicit year, a relative date, and Korean noon and midnight", () => {
    expect(parseDirectCalendarRegistration("2027년 1월 1일 오전 12시 촬영 등록", "2026-12-31")?.[0])
      .toMatchObject({ date: "2027-01-01", time: "00:00" });
    expect(parseDirectCalendarRegistration("내일 오후 12시 30분 리허설 추가해 주세요", "2026-12-31")?.[0])
      .toMatchObject({ date: "2027-01-01", time: "12:30" });
  });

  it.each([
    "2026-02-30 14:00 팀 회의 등록",
    "12월 20일 오후 13시 촬영 등록",
    "12월 20일 오후 3시 촬영은 하지 말고 미팅 등록",
    "12월 20일 오후 3시 촬영 등록해줘?",
    "12월 20일 오후 3시 촬영 등록하고 견적 보내줘",
    "12월 20일 오후 3시 촬영 등록, 24일 시간 미정 리허설 등록",
    "12월 20일 오후 3시 촬영 알림도 등록",
    "12월 20일 오후 3시 신규 고객 등록",
  ])("leaves the request to interpretation when it is ambiguous or needs another action: %s", (input) => {
    expect(parseDirectCalendarRegistration(input, "2026-12-12")).toBeUndefined();
  });
});

// 2026-12-26은 토요일이다.
describe("Calendar requests handled without AI", () => {
  const today = "2026-12-26";
  const one = (message: string, on = today) => {
    const parsed = parseCalendarRequest(message, on);
    return parsed?.kind === "register" && parsed.appointments.length === 1 ? parsed.appointments[0] : undefined;
  };
  const row = (date: string, time: string, title: string, location: string | null = null) => ({ date, time, title, location });

  it.each([
    ["다음주 화요일 오후 5시반 YPO 답사 신라호텔에서", row("2026-12-29", "17:30", "YPO 답사", "신라호텔")],
    ["12/28 15시 촬영 넣어줘", row("2026-12-28", "15:00", "촬영")],
    ["내일 오후3시 미팅", row("2026-12-27", "15:00", "미팅")],
    ["오늘 오전 9시 원장님 미팅 잡아줘", row("2026-12-26", "09:00", "원장님 미팅")],
    ["모레 15:00 촬영을 추가해 주세요", row("2026-12-28", "15:00", "촬영")],
    ["이번주 일요일 오후 1시 상담", row("2026-12-27", "13:00", "상담")],
    ["다음 주 일요일 오후 1시 상담 예약해줘", row("2027-01-03", "13:00", "상담")],
    ["월요일 오후 3시 서울온안과 촬영", row("2026-12-28", "15:00", "서울온안과 촬영")],
    ["금요일 오후 3시 회의 등록해 줘", row("2027-01-01", "15:00", "회의")],
    ["12월 28일 오후 3시 20분 리허설 등록", row("2026-12-28", "15:20", "리허설")],
    ["28일에 오후 3시에 촬영", row("2026-12-28", "15:00", "촬영")],
    ["2026-12-28 오후 3시 촬영", row("2026-12-28", "15:00", "촬영")],
    ["28일 오후 5시 반상회", row("2026-12-28", "17:00", "반상회")],
    ["28일 오후 3시 신라호텔에서 YPO 답사 일정에 넣어 주세요", row("2026-12-28", "15:00", "YPO 답사", "신라호텔")],
    ["28일 오후 3시 원장님과 신라호텔에서 미팅", row("2026-12-28", "15:00", "원장님과 미팅", "신라호텔")],
    ["28일 오후 3시 촬영 @신라호텔 3층", row("2026-12-28", "15:00", "촬영", "신라호텔 3층")],
    ["28일 오후 3시 촬영 장소 서울 신라호텔 등록", row("2026-12-28", "15:00", "촬영", "서울 신라호텔")],
  ])("registers %s", (message, expected) => {
    expect(one(message)).toEqual(expected);
  });

  it("registers several lines, with and without an ending", () => {
    expect(parseCalendarRequest("내일 오후 3시 미팅, 28일 15시 촬영 @신라호텔\n다음주 수요일 오전 10시 답사 넣어줘", today)).toEqual({
      kind: "register", explicit: false,
      appointments: [row("2026-12-27", "15:00", "미팅"), row("2026-12-28", "15:00", "촬영", "신라호텔"), row("2026-12-30", "10:00", "답사")],
    });
  });

  it("asks only 오전/오후 when the hour is unclear, and each button registers as it is", () => {
    const asked = parseCalendarRequest("월요일 3시 서울온안과 촬영", today);
    if (asked?.kind !== "ask") throw new Error("expected a question");
    expect(asked.question).toBe('12월 28일 "서울온안과 촬영", 오전 3시인가요, 오후 3시인가요?');
    expect(asked.choices.map(({ label }) => label)).toEqual(["오전 3시", "오후 3시"]);
    // 해가 바뀐 뒤 눌러도 같은 날짜로 등록된다.
    expect(asked.choices.map(({ value }) => one(value, "2027-01-04"))).toEqual([
      row("2026-12-28", "03:00", "서울온안과 촬영"), row("2026-12-28", "15:00", "서울온안과 촬영"),
    ]);
  });

  it("keeps the place and the other rows while it asks one time after another", () => {
    const first = parseCalendarRequest("월요일 3시 반 답사 신라호텔에서, 화요일 오후 2시 회의, 수요일 12:00 점심", today);
    if (first?.kind !== "ask") throw new Error("expected a question");
    const second = parseCalendarRequest(first.choices[1].value, today);
    if (second?.kind !== "ask") throw new Error("expected a second question");
    expect(second.choices.map(({ label }) => label)).toEqual(["오전 12시", "오후 12시"]);
    expect(parseCalendarRequest(second.choices[1].value, today)).toEqual({ kind: "register", explicit: true, appointments: [
      row("2026-12-28", "15:30", "답사", "신라호텔"), row("2026-12-29", "14:00", "회의"), row("2026-12-30", "12:00", "점심"),
    ] });
  });

  it.each([
    "매주 월요일 회의", "28일 촬영 3시로 바꿔줘", "내일 미팅", "오후 3시 미팅", "내일 오후 3시",
    "토요일 오후 3시 촬영", // 오늘이 토요일이라 오늘인지 다음 주인지 모른다.
    "이번주 월요일 오후 3시 촬영", "20일 오후 3시 촬영", "1월 5일 오후 3시 촬영", // 이미 지난 날짜
    "다음주 오후 3시 촬영", "다음 달 3일 오후 3시 촬영", "내일 오후 3시부터 5시까지 촬영",
    "내일 오후 3시 일정 뭐야", "내일 오후 3시 비어 있어", "내일 오후 3시 미팅 알려줘", "내일 오후 3시 신라호텔에서 만나자",
    "내일 오후 3시 촬영 준비됐어", "내일 오후 3시 미팅으로", "내일 오후 3시 촬영 취소", "내일 오후 3시 촬영 끝났습니다",
    "내일 오후 3시 촬영 잡고 견적서 넣어줘", "내일 오후 3시 촬영 사진 정리",
    "내일 오후 3시 답사 서울 신라호텔에서", "내일 오후 3시 촬영 장소 답사", "내일 오후 3시 서울 신라호텔에서 답사",
  ])("leaves it to Hermes: %s", (message) => {
    expect(parseCalendarRequest(message, today)).toBeUndefined();
  });
});

async function sendChat(message: string, context?: Record<string, unknown>) {
  const response = await handleOliviaStreamPost(new NextRequest("http://localhost/api/olivia/v2/stream", {
    method: "POST",
    body: JSON.stringify({ message, context, clientRequestId: "request", responseId: "response" }),
  }));
  return (await response.text()).trim().split("\n\n").map((entry) => JSON.parse(entry.slice(6)) as OliviaStreamEvent);
}

function savedCalendarResult(saved: number): OliviaToolResult {
  return {
    tool: "calendar_add_bulk",
    success: saved === 2,
    code: saved === 2 ? undefined : "PARTIAL_SUCCESS",
    data: { created: appointments.slice(0, saved).map((task, index) => ({ task: { ...task, id: `row-${index}` } })), failedCount: 2 - saved },
    verification: { executed: true, persisted: saved === 2, resourceExists: saved > 0 },
  };
}

describe("Verified chat calendar updates", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.setSystemTime(new Date("2026-12-12T02:00:00Z"));
    vi.stubEnv("OLIVIA_DIRECT_TOOL_EXECUTION", "1");
    mocks.history.mockResolvedValue([]);
    mocks.memories.mockResolvedValue([]);
    mocks.interpretPhoto.mockResolvedValue({ engine: "hermes" });
    mocks.saveMessage.mockResolvedValue({ message: { id: "message" }, duplicate: false });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it("saves explicit requests without waiting for either Hermes step or chat history", async () => {
    mocks.execute.mockResolvedValue({ result: savedCalendarResult(2), uiActions: [] });
    const events = await sendChat(request);
    expect(mocks.execute).toHaveBeenCalledOnce();
    const [call] = mocks.execute.mock.calls[0];
    expect(call.name).toBe("calendar_add_bulk");
    expect(JSON.parse(call.arguments)).toEqual({ tasks: appointments });
    expect(mocks.interpretPhoto).not.toHaveBeenCalled();
    expect(mocks.hermes).not.toHaveBeenCalled();
    expect(mocks.history).not.toHaveBeenCalled();
    expect(mocks.memories).not.toHaveBeenCalled();
    expect(events.filter((event) => event.type === "calendar_updated")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "message_complete", finalText: "일정 2건 등록했어요 (20일 15:00, 24일 16:00)" });
  });

  it("refreshes the calendar when one of two appointments was verified", async () => {
    mocks.execute.mockResolvedValue({ result: savedCalendarResult(1), uiActions: [] });
    const events = await sendChat(request);
    expect(events).toContainEqual({ type: "calendar_updated" });
    expect(events.at(-1)).toMatchObject({ finalText: "일정 1건 등록했어요 (20일 15:00)\n일정 1건은 등록하지 못했어요." });
  });

  it("does not publish a calendar update for a failed write", async () => {
    mocks.execute.mockResolvedValue({ result: { tool: "calendar_add_bulk", success: false, error: "저장 실패" }, uiActions: [] });
    const events = await sendChat(request);
    expect(events.some((event) => event.type === "calendar_updated")).toBe(false);
    expect(events).toContainEqual(expect.objectContaining({ type: "text_delta", delta: "저장 실패" }));
  });

  it("refreshes from Hermes' verified persistence even when no tool event was streamed", async () => {
    mocks.hermes.mockImplementation(async ({ saveTurnAssistant }) => {
      await saveTurnAssistant("일정 1건 등록했어요", {
        verifiedWork: [{ kind: "calendar", appointments: [{ id: "audit-row", date: "2026-12-24", time: "16:00" }], failedCount: 0 }],
      });
      return { handled: true };
    });
    const events = await sendChat("다음 주 중 빈 시간으로 미팅 일정을 잡아줘");
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.hermes).toHaveBeenCalledOnce();
    expect(events).toContainEqual({ type: "calendar_updated" });
  });

  it("asks 오전/오후 with two buttons, saves nothing, and calls no AI", async () => {
    const events = await sendChat("월요일 3시 서울온안과 촬영");
    expect(events).toContainEqual(expect.objectContaining({ type: "choice_block", block: {
      type: "calendar_time_choices", choices: [expect.objectContaining({ label: "오전 3시" }), expect.objectContaining({ label: "오후 3시" })],
    } }));
    for (const call of [mocks.execute, mocks.interpretPhoto, mocks.hermes]) expect(call).not.toHaveBeenCalled();
    const saved = mocks.saveMessage.mock.calls.at(-1)![1];
    expect(saved.metadata.hermesUsage).toEqual({ calls: 0, sentChars: 0 });
    // 다시 열어도 버튼이 남아 있도록 저장한다.
    expect(saved.metadata.blocks.at(-1).type).toBe("calendar_time_choices");

    mocks.execute.mockResolvedValue({ result: savedCalendarResult(2), uiActions: [] });
    await sendChat(saved.metadata.blocks.at(-1).choices[1].value);
    expect(JSON.parse(mocks.execute.mock.calls[0][0].arguments)).toEqual({ date: "2026-12-14", time: "15:00", title: "서울온안과 촬영", location: null });
    expect(mocks.hermes).not.toHaveBeenCalled();
  });

  it.each([
    ["촬영은 언제 할까요?", 0, "28일 오후 3시 촬영", false],
    ["촬영은 언제 할까요?", 0, "28일 오후 3시 촬영 등록해줘", true],
    ["촬영은 언제 할까요?", 60, "28일 오후 3시 촬영", true],
    ["견적서를 열었어요.", 0, "28일 오후 3시 촬영", true],
  ])("does not take an answer to a question as a new appointment: %s (%i분 전) → %s", async (asked, minutesAgo, message, registers) => {
    mocks.history.mockResolvedValue([{ id: "q", role: "assistant", content: asked, metadata: {}, created_at: new Date(Date.now() - minutesAgo * 60_000).toISOString() }]);
    mocks.execute.mockResolvedValue({ result: savedCalendarResult(2), uiActions: [] });
    mocks.hermes.mockResolvedValue({ handled: true });
    await sendChat(message);
    expect(mocks.execute).toHaveBeenCalledTimes(registers ? 1 : 0);
    expect(mocks.hermes).toHaveBeenCalledTimes(registers ? 0 : 1);
  });

  it("does not take a correction of an open confirmation card as a new appointment", async () => {
    mocks.conversation.mockReturnValue({ metadata: { pendingAction: {
      id: "p", status: "pending", toolName: "apply_quote_publish", toolInput: {}, intent: "publish", prompt: "발행할까요?", createdAt: new Date().toISOString(),
    } } });
    mocks.hermes.mockResolvedValue({ handled: true });
    await sendChat("28일 오후 3시 촬영");
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.hermes).toHaveBeenCalledOnce();
  });

  it.each([
    ["글로리의원 견적서 열어줘", undefined, 0],
    ["내일 날씨 어때", undefined, 0],
    ["벨라비타 RAW 매칭 해줘", undefined, 1],
    ["이거 정리해", { bridgeSelection: { folderKey: "local:ad40663c-84d5-4b3d-9348-c23be25c22c6/JPG전체", selectedCount: 3, source: "adobe" } }, 1],
    ["이대로 해", { bridgeSelection: { folderKey: "local:ad40663c-84d5-4b3d-9348-c23be25c22c6/JPG전체", selectedCount: 3, source: "adobe" } }, 1],
  ])("asks whether it is photo work only when it may be: %s", async (message, context, calls) => {
    mocks.hermes.mockResolvedValue({ handled: true });
    await sendChat(message, context);
    expect(mocks.interpretPhoto).toHaveBeenCalledTimes(calls);
  });

  it("does not re-run a replay of the same request", async () => {
    mocks.saveMessage.mockResolvedValue({ message: { id: "message" }, duplicate: true });
    await sendChat(request);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.saveMessage).toHaveBeenCalledOnce();
  });
});
