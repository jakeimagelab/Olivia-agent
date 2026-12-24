import { beforeEach, describe, expect, it, vi } from "vitest";
import { memorySupabase, type MemoryTables } from "./helpers/memorySupabase";

const approve = vi.hoisted(() => vi.fn());
const memos = vi.hoisted(() => new Map<string, any>());

vi.mock("@/lib/core/commands/photo", () => ({ approveSourceSeparation: approve }));
vi.mock("@/lib/olivia/dailyWorkMemoStorage", () => ({
  readStoredMemo: async (_db: unknown, date: string) => memos.get(date) ?? null,
  saveDailyWorkMemo: async (_db: unknown, memo: any) => { memos.set(memo.date, memo); return memo; },
}));
// 실제 표의 (channel, external_message_id) 유일 조건을 그대로 흉내 낸다.
vi.mock("@/lib/assistant/conversations/service", () => ({
  getOrCreateAssistantConversation: async () => ({ id: "conversation", owner_id: "owner" }),
  saveAssistantMessage: async (db: any, input: any) => {
    const rows = db.tables.olivia_chat_messages as any[];
    const existing = rows.find((row) => row.external_message_id === input.externalMessageId);
    if (existing) return { message: existing, duplicate: true };
    const row = {
      id: `message-${rows.length + 1}`, owner_id: input.ownerId, conversation_id: input.conversationId, channel: input.channel,
      content: input.content, external_message_id: input.externalMessageId, metadata: input.metadata,
      created_at: new Date(Date.UTC(2026, 11, 24, 0, 0, rows.length)).toISOString(),
    };
    rows.push(row);
    return { message: row, duplicate: false };
  },
}));

import { answerHomeAsk, checkHomeAsks } from "@/lib/olivia/homeAsks";
import { findOverdueSchedules, scheduleEndsAt, setScheduleCompleted } from "@/lib/olivia/scheduleCheck";

const TASK = "11111111-1111-4111-8111-111111111111";
const NOON = new Date("2026-12-24T12:00:00+09:00");
const NEXT_DAY = new Date("2026-12-25T09:00:00+09:00");

function schedule(patch: Record<string, unknown> = {}) {
  return { id: TASK, title: "서울온안과 촬영", date: "2026-12-24", time: "09:00", end_time: "11:00", completed: false, ...patch };
}
function project(id: string, status = "READY") {
  return { id, project_name: `폴더 ${id}`, status, updated_at: "2026-12-24T00:00:00Z", notification_deferred_until: null, notification_dismissed_at: null };
}
function createDb(tables: MemoryTables = {}) {
  return memorySupabase({ calendar_tasks: [], photo_storage_projects: [], olivia_chat_messages: [], ...tables }) as any;
}
const messages = (db: any) => db.tables.olivia_chat_messages as any[];
const asks = (db: any) => messages(db).filter((row) => row.external_message_id.startsWith("home-ask:"));
const block = (row: any) => row.metadata.blocks[0];

beforeEach(() => {
  memos.clear();
  approve.mockReset();
  approve.mockImplementation(async (_db: unknown, id: string) => ({ ok: true, value: { project: { id } }, idempotent: false }));
});

describe("일정이 끝난 시각", () => {
  it("종료 시간, 시작 1시간 뒤, 종일 순서로 한국 시간으로 판단한다", () => {
    expect(scheduleEndsAt({ date: "2026-12-24", time: "09:00", end_time: "11:00" })).toBe(Date.parse("2026-12-24T11:00:00+09:00"));
    expect(scheduleEndsAt({ date: "2026-12-24", time: "09:00", end_time: null })).toBe(Date.parse("2026-12-24T10:00:00+09:00"));
    expect(scheduleEndsAt({ date: "2026-12-24", time: null, end_time: null })).toBe(Date.parse("2026-12-25T00:00:00+09:00"));
    expect(scheduleEndsAt({ date: "2026-12-24", time: "22:00", end_time: "01:00" })).toBe(Date.parse("2026-12-25T01:00:00+09:00"));
  });

  it("업무 카드에서 이미 체크한 일정은 지난 일정으로 보지 않는다", async () => {
    const db = createDb({ calendar_tasks: [schedule()] });
    expect(await findOverdueSchedules(db, "2026-12-24", NOON.getTime())).toHaveLength(1);
    memos.set("2026-12-24", { date: "2026-12-24", todayTasks: [], done: [], todo: [], notes: "", savedAt: null, calendarChecks: { [TASK]: true } });
    expect(await findOverdueSchedules(db, "2026-12-24", NOON.getTime())).toHaveLength(0);
  });

  it("완료로 바꾸면 업무 카드에 남은 반대 체크도 함께 고친다", async () => {
    const db = createDb({ calendar_tasks: [schedule()] });
    memos.set("2026-12-24", { date: "2026-12-24", todayTasks: [], done: [], todo: [], notes: "", savedAt: null, calendarChecks: { [TASK]: false } });
    await setScheduleCompleted(db, TASK, true);
    expect(db.tables.calendar_tasks[0].completed).toBe(true);
    expect(memos.get("2026-12-24").calendarChecks[TASK]).toBe(true);
  });
});

describe("먼저 묻기", () => {
  it("끝날 시각이 지난 일정만 묻고, 같은 날 다시 확인해도 한 번만 묻는다", async () => {
    const db = createDb({ calendar_tasks: [schedule(), schedule({ id: "later", title: "오후 회의", time: "15:00", end_time: "16:00" })] });
    expect(await checkHomeAsks(db, "owner", NOON)).toBe(1);
    expect(await checkHomeAsks(db, "owner", NOON)).toBe(0);
    expect(asks(db)).toHaveLength(1);
    expect(asks(db)[0].content).toBe("오늘 9시 서울온안과 촬영 끝나셨나요?");
  });

  it("[끝남]은 일정을 실제로 체크하고 결과를 한 줄 남긴다", async () => {
    const db = createDb({ calendar_tasks: [schedule()] });
    await checkHomeAsks(db, "owner", NOON);
    const askId = asks(db)[0].external_message_id;
    expect(await answerHomeAsk(db, { ownerId: "owner", askId, answer: "done" })).toMatchObject({ ok: true });
    expect(db.tables.calendar_tasks[0].completed).toBe(true);
    expect(block(asks(db)[0]).state).toBe("done");
    expect(messages(db).at(-1).content).toBe("✓ 서울온안과 촬영 — 완료로 체크했어요");
    expect(await answerHomeAsk(db, { ownerId: "owner", askId, answer: "done" })).toMatchObject({ ok: true, alreadyAnswered: true });
    expect(messages(db)).toHaveLength(2);
  });

  it("[아직]이라고 답한 일정은 다음 날에도 다시 묻지 않는다", async () => {
    const db = createDb({ calendar_tasks: [schedule()] });
    await checkHomeAsks(db, "owner", NOON);
    await answerHomeAsk(db, { ownerId: "owner", askId: asks(db)[0].external_message_id, answer: "later" });
    await checkHomeAsks(db, "owner", NEXT_DAY);
    expect(asks(db)).toHaveLength(1);
    expect(db.tables.calendar_tasks[0].completed).toBe(false);
  });

  it("답하지 않은 질문은 다음 날 한 번 더 묻고 옛 카드는 닫는다", async () => {
    const db = createDb({ calendar_tasks: [schedule()] });
    await checkHomeAsks(db, "owner", NOON);
    await checkHomeAsks(db, "owner", NEXT_DAY);
    expect(asks(db).map((row) => block(row).state)).toEqual(["expired", "pending"]);
    expect(asks(db)[1].content).toContain("어제 9시");
  });

  it("다른 화면에서 먼저 체크하면 카드를 닫는다", async () => {
    const db = createDb({ calendar_tasks: [schedule()] });
    await checkHomeAsks(db, "owner", NOON);
    db.tables.calendar_tasks[0].completed = true;
    await checkHomeAsks(db, "owner", NOON);
    expect(block(asks(db)[0]).state).toBe("expired");
  });

  it("[모두 진행]은 기존 승인 함수를 폴더마다 부르고 작업을 추적한다", async () => {
    const db = createDb({ photo_storage_projects: [project("a"), project("b"), project("c", "MERGING")] });
    await checkHomeAsks(db, "owner", NOON);
    expect(asks(db)[0].content).toBe("JPG정리 승인 대기 2건이 있어요. 진행할까요?");
    await answerHomeAsk(db, { ownerId: "owner", askId: asks(db)[0].external_message_id, answer: "approve" });
    expect(approve.mock.calls.map(([, id]) => id)).toEqual(["a", "b"]);
    expect(messages(db).at(-1).content).toContain("JPG정리 2건을 시작했어요");
    expect(messages(db).at(-1).metadata.trackedPhotoJobs.map((job: any) => job.id)).toEqual(["a", "b"]);
  });

  it("승인에 실패한 폴더는 시작했다고 말하지 않고 카드에 남긴다", async () => {
    const db = createDb({ photo_storage_projects: [project("a"), project("b")] });
    approve.mockImplementation(async (_db: unknown, id: string) => id === "a"
      ? { ok: true, value: { project: { id } }, idempotent: false } : { ok: false, reason: "상태가 바뀌었습니다.", code: "STATE_CHANGED" });
    await checkHomeAsks(db, "owner", NOON);
    await answerHomeAsk(db, { ownerId: "owner", askId: asks(db)[0].external_message_id, answer: "approve" });
    const result = messages(db).at(-1);
    expect(result.content).toContain("JPG정리 1건을 시작했어요");
    expect(result.content).toContain("시작하지 못한 1건: 폴더 b — 상태가 바뀌었습니다.");
    expect(result.metadata.trackedPhotoJobs).toHaveLength(1);
    expect(block(asks(db)[0])).toMatchObject({ state: "pending", projects: [{ id: "b" }] });
  });

  it("모두 실패하면 시작했다는 말도 추적 작업도 남기지 않는다", async () => {
    const db = createDb({ photo_storage_projects: [project("a")] });
    approve.mockResolvedValue({ ok: false, reason: "연결 오류", code: "FAILED" });
    await checkHomeAsks(db, "owner", NOON);
    await answerHomeAsk(db, { ownerId: "owner", askId: asks(db)[0].external_message_id, answer: "approve" });
    expect(messages(db).at(-1).content).not.toContain("시작했어요");
    expect(messages(db).at(-1).metadata.trackedPhotoJobs).toBeUndefined();
  });

  it("[골라서]는 고른 폴더만 진행하고 카드에 없는 폴더는 무시한다", async () => {
    const db = createDb({ photo_storage_projects: [project("a"), project("b")] });
    await checkHomeAsks(db, "owner", NOON);
    await answerHomeAsk(db, { ownerId: "owner", askId: asks(db)[0].external_message_id, answer: "approve", projectIds: ["b", "other"] });
    expect(approve.mock.calls.map(([, id]) => id)).toEqual(["b"]);
    db.tables.photo_storage_projects[1].status = "MERGE_APPROVED";
    await checkHomeAsks(db, "owner", NEXT_DAY);
    expect(asks(db)).toHaveLength(1);
  });
});
