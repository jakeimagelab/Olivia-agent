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
}));

vi.mock("@/lib/passkey", () => ({ isAdminSession: () => true }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => ({
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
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

import { parseDirectCalendarRegistration } from "@/lib/olivia/v2/stream/calendarRegistration";
import { handleOliviaStreamPost } from "@/lib/olivia/v2/stream/streamRoute";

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
    "12월 20일 3시 행사 촬영 등록",
    "24일 오후 4시 준비 미팅 등록",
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

async function sendChat(message: string) {
  const response = await handleOliviaStreamPost(new NextRequest("http://localhost/api/olivia/v2/stream", {
    method: "POST",
    body: JSON.stringify({ message, clientRequestId: "request", responseId: "response" }),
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

  it("does not re-run a replay of the same request", async () => {
    mocks.saveMessage.mockResolvedValue({ message: { id: "message" }, duplicate: true });
    await sendChat(request);
    expect(mocks.execute).not.toHaveBeenCalled();
    expect(mocks.saveMessage).toHaveBeenCalledOnce();
  });
});
