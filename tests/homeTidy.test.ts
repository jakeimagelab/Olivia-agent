import { beforeEach, describe, expect, it, vi } from "vitest";
import { memorySupabase } from "./helpers/memorySupabase";

vi.mock("@/lib/olivia/dailyWorkMemoStorage", () => ({ readStoredMemo: async () => null, saveDailyWorkMemo: async () => undefined }));
vi.mock("@/lib/assistant/conversations/service", () => ({
  getOrCreateAssistantConversation: async () => ({ id: "conversation" }),
  saveAssistantMessage: async (db: any, input: any) => { db.tables.olivia_chat_messages.push(input); return { message: input, duplicate: false }; },
}));

import { withoutDismissed } from "@/lib/olivia/homeDismissals";
import { findShootFolder, isExpiredApproval, isStaleMail, tidyHomeConfirmations } from "@/lib/olivia/homeTidy";

const AT = new Date("2026-12-24T12:00:00+09:00");
const TODAY = "2026-12-24";
const ago = (days: number) => new Date(AT.getTime() - days * 86_400_000).toISOString();
const approval = (id: string, days: number, run: string | null = null) => ({ id, workflow_run_id: run, created_at: ago(days), status: "pending" });
const mail = (id: string, days: number, patch = {}) => ({ id, status: "draft", created_at: ago(days), updated_at: ago(days), scheduled_at: null, ...patch });
const folder = (project_name: string, created_at = "2026-12-23T14:00:00Z") => ({ project_name, created_at });
const task = (id: string, title: string, patch = {}) => ({ id, title, date: "2026-12-23", time: "11:00", end_time: "12:00", completed: false, category: "shooting", ...patch });

describe("승인·메일이 지난 것인지", () => {
  it("촬영 전에 만든 승인은 촬영일이 지나면, 나머지는 30일이 넘으면 뺀다", () => {
    expect(isExpiredApproval(approval("a", 5), "2026-12-23", TODAY, AT.getTime())).toBe(true);
    expect(isExpiredApproval(approval("a", 5), TODAY, TODAY, AT.getTime())).toBe(false);
    // 원본 전달처럼 촬영 뒤에 생긴 승인을 곧바로 치우지 않는다.
    expect(isExpiredApproval(approval("a", 1), "2026-12-20", TODAY, AT.getTime())).toBe(false);
    expect(isExpiredApproval(approval("a", 31), null, TODAY, AT.getTime())).toBe(true);
    expect(isExpiredApproval(approval("a", 29), null, TODAY, AT.getTime())).toBe(false);
  });

  it("최근에 고쳤거나 보낼 날을 예약한 메일은 남긴다", () => {
    expect(isStaleMail(mail("m", 31), AT.getTime())).toBe(true);
    expect(isStaleMail(mail("m", 60, { updated_at: ago(2) }), AT.getTime())).toBe(false);
    expect(isStaleMail(mail("m", 60, { scheduled_at: ago(-3) }), AT.getTime())).toBe(false);
  });
});

describe("같은 날짜와 이름의 촬영 폴더", () => {
  it.each([["나우다제품촬영", "1223_나우다"], ["글로리의원촬영", "1223_글로리의원"], ["JDCS 촬영", "1223_JDCS"], ["뽀빠이사진촬영", "1223_뽀빠이마취통증의학과(본촬영)"]])(
    "%s ↔ %s", (title, name) => { expect(findShootFolder({ title, date: "2026-12-23" }, [folder(name), folder("1223_지역난방공사")])).toBe(name); });

  it("이름·날짜·해가 다르거나 후보가 둘이면 판단하지 않는다", () => {
    const find = (...folders: ReturnType<typeof folder>[]) => findShootFolder({ title: "나우다제품촬영", date: "2026-12-23" }, folders);
    expect(find(folder("1223_지역난방공사"), folder("1222_나우다"), folder("무제 폴더"))).toBeUndefined();
    expect(find(folder("1223_나우다", "2025-12-23T14:00:00Z"))).toBeUndefined();
    expect(find(folder("1223_나우다"), folder("1223_나우다제품"))).toBeUndefined();
    expect(findShootFolder({ title: "촬영", date: "2026-12-23" }, [folder("1223_나우다")])).toBeUndefined();
  });
});

describe("대표님 확인 자동 정리", () => {
  let db: any;
  beforeEach(() => {
    db = memorySupabase({
      agent_approvals: [approval("old", 40), approval("shot", 5, "run"), approval("new", 2)], workflow_runs: [{ id: "run", shoot_date: "2026-12-23" }],
      mailing_queue: [mail("stale", 40), mail("recent", 3)], olivia_events: [], olivia_chat_messages: [],
      photo_storage_projects: [folder("1223_나우다"), folder("1223_글로리의원")],
      calendar_tasks: [task("shoot", "나우다제품촬영"), task("meeting", "나우다 미팅", { category: "client" }), task("no-folder", "서공예 촬영"), task("g1", "글로리의원 1차"), task("g2", "글로리의원 2차")],
    });
  });

  it("근거가 있는 것만 빼고, 승인·메일 상태는 바꾸지 않고, 한 번만 알린다", async () => {
    expect(await tidyHomeConfirmations(db, "owner", AT)).toBe(4);
    expect(db.tables.calendar_tasks.filter((row: any) => row.completed).map(({ id }: any) => id)).toEqual(["shoot"]);
    expect(db.tables.agent_approvals.every(({ status }: any) => status === "pending")).toBe(true);
    expect(db.tables.mailing_queue.every(({ status }: any) => status === "draft")).toBe(true);
    expect((await withoutDismissed(db, "approval.expired", db.tables.agent_approvals)).map(({ id }: any) => id)).toEqual(["new"]);
    expect(db.tables.olivia_chat_messages.map(({ content }: any) => content)).toEqual([
      "✓ 나우다제품촬영 — 촬영 폴더(1223_나우다)가 들어와 있어서 완료로 체크했어요.\n지난 승인 2건, 오래된 메일 1건을 확인 목록에서 뺐어요. 승인하거나 보내지는 않았어요."]);
    expect(await tidyHomeConfirmations(db, "owner", AT)).toBe(0);
    expect(db.tables.olivia_chat_messages).toHaveLength(1);
  });
});
