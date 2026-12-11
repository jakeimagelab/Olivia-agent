import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OliviaStreamEvent, OliviaToolResult } from "@/lib/olivia/v2/types";

const mocks = vi.hoisted(() => ({
  chat: vi.fn(),
  auditRows: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/assistant/brain", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/assistant/brain")>(),
  hermesProvider: { engine: "hermes", chat: mocks.chat },
}));

vi.mock("@/lib/supabase", () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      if (table !== "assistant_audit_logs") throw new Error("Unexpected DB operation: " + table);
      return {
        insert: async (row: Record<string, unknown>) => {
          mocks.auditRows.push(row);
          return { error: null };
        },
        select: () => {
          let rows = [...mocks.auditRows];
          const query = {
            eq: (key: string, value: unknown) => { rows = rows.filter((row) => row[key] === value); return query; },
            order: async () => ({ data: rows, error: null }),
          };
          return query;
        },
      };
    },
  }),
}));

import { getSupabaseAdmin } from "@/lib/supabase";
import { BrainUnavailableError } from "@/lib/assistant/brain";
import { recordHermesVerifiedWork } from "@/lib/hermes/toolAudit";
import { runHermesTurn } from "@/lib/olivia/v2/stream/hermesTurn";
import { verifiedWorkFromTool, verifiedWorkSummaryFromMetadata } from "@/lib/olivia/v2/verifiedWork";
import { resolveCompletedActionAcknowledgement } from "@/lib/olivia/v2/toolSelection";

const requestId = "b952b62a-6a3d-4ebb-b736-d6236f91037d";
const unrelatedId = "d2049cae-12a7-47db-9d46-d64369f25f02";
const first = { id: "calendar-1", date: "2026-12-13", time: "14:00", title: "이기숙 원장님 촬영" };
const second = { id: "calendar-2", date: "2026-12-29", time: "13:00", title: "회장님 공연 촬영" };
const message = "12월 13일 오후 2시 이기숙원장님촬영 등록 / 12월 29일 오후 1시 안봉혁회장님공연촬영 등록";
const summary = "일정 2건 등록했어요 (13일 14:00, 29일 13:00)";
const verification = { executed: true, persisted: true, resourceExists: true };
const savedBulk: OliviaToolResult = {
  tool: "calendar_add_bulk", success: true, verification,
  data: {
    created: [first, second].map((task) => ({ task, taskId: task.id })),
    failedCount: 0,
  },
};

function respond() {
  const send = vi.fn<(event: OliviaStreamEvent) => void>();
  const save = vi.fn<(content: string, metadata: Record<string, unknown>) => Promise<unknown>>();
  const route = vi.fn();
  const run = runHermesTurn({
    db: getSupabaseAdmin() as SupabaseClient, ownerId: "owner", conversationId: "conversation",
    effectiveContext: { recentActions: [], revision: 0 }, messageChannel: "web", today: "2026-12-11",
    message, history: [], taughtMemories: [], photoDirectTurn: false, requestId,
    requestClass: "TOOL_ACTION", selectedToolCount: 0, signal: new AbortController().signal,
    messageId: "response", send, saveTurnAssistant: save, onRouteState: route, onResolvedContext: vi.fn(), onFirstToken: vi.fn(),
  });
  return { run, save, route };
}

describe("Verified results for Olivia chat after independent Hermes requests", () => {
  beforeEach(() => {
    mocks.chat.mockReset();
    mocks.auditRows = [];
  });

  it("returns the two verified calendar rows when the stream reports zero tools", async () => {
    for (const task of [first, second]) {
      await recordHermesVerifiedWork(requestId, { tool: "calendar_add", success: true, verification, data: { task } });
    }
    mocks.chat.mockResolvedValue({ type: "message", text: "연결이 지연되어 실행 결과를 확인하기 어렵습니다.", toolCalls: [], runId: requestId });
    const { run, save } = respond();
    await expect(run).resolves.toEqual({ handled: true });
    const [reply, metadata] = save.mock.calls[0];
    expect(reply).toBe(summary);
    expect(verifiedWorkSummaryFromMetadata(metadata)).toBe(summary);
    expect(resolveCompletedActionAcknowledgement("응", [{ role: "assistant", metadata }])).toBe(summary);
    expect(mocks.chat).toHaveBeenCalledWith(expect.objectContaining({ requestId }));
    expect(mocks.auditRows).toHaveLength(2);
  });

  it("recovers after Hermes fails and uses the saved evidence in the warning badge", async () => {
    await recordHermesVerifiedWork(requestId, savedBulk);
    mocks.chat.mockRejectedValue(new BrainUnavailableError("Hermes 응답 시간 초과", true));
    const { run, save, route } = respond();
    await expect(run).resolves.toEqual({ handled: true });
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0][0]).toBe(summary);
    expect(verifiedWorkSummaryFromMetadata(save.mock.calls[0][1])).toBe(summary);
    expect(route).toHaveBeenCalledWith(expect.objectContaining({ chatRouteLabel: "FALLBACK", fallbackReason: "Hermes 응답 시간 초과" }));
    expect(mocks.chat).toHaveBeenCalledOnce();
  });

  it("leaves results from other requests and unverified drafts out of the failure report", async () => {
    await recordHermesVerifiedWork(unrelatedId, savedBulk);
    await recordHermesVerifiedWork(requestId, { tool: "create_quote", success: true,
      verification: { executed: true, persisted: false }, data: { summary: "견적서를 만들었어요." } });
    mocks.chat.mockRejectedValue(new BrainUnavailableError("Hermes 응답 시간 초과", true));
    const { run, save } = respond();
    await expect(run).resolves.toMatchObject({ handled: false });
    expect(save).not.toHaveBeenCalled();
    expect(mocks.auditRows).toHaveLength(1);
  });

  it("counts only verified registrations and mentions the failed item once", () => {
    const work = verifiedWorkFromTool({
      ...savedBulk, success: false, code: "PARTIAL_SUCCESS", verification: { ...verification, persisted: false },
      data: { created: [{ task: first, taskId: first.id }], failedCount: 1, requestedCount: 2 },
    });
    expect(verifiedWorkSummaryFromMetadata({ verifiedWork: [work, work] }))
      .toBe("일정 1건 등록했어요 (13일 14:00)\n일정 1건은 등록하지 못했어요.");
  });

  it("uses each saved quote or photo job's actual report", () => {
    const quote = verifiedWorkFromTool({ tool: "apply_quote_create", success: true, verification,
      data: { summary: "JDCS 견적서를 임시문서함에 저장했어요." } });
    const photo = verifiedWorkFromTool({ tool: "start_photo_source_prep", success: true, verification,
      data: { summary: "JPG 정리 작업을 등록했어요." } });
    expect(verifiedWorkSummaryFromMetadata({ verifiedWork: [quote, photo] }))
      .toBe("JDCS 견적서를 임시문서함에 저장했어요.\nJPG 정리 작업을 등록했어요.");
  });
});
