import { afterEach, describe, expect, it, vi } from "vitest";
import { addWork, todayWorkRows, tomorrowWorkRows } from "@/components/olivia-mobile/MobileWorkProvider";
import { chatDateLabel, nextNasNotice } from "@/lib/olivia/mobile/chatNotices";
import { clientChecklist } from "@/lib/olivia/mobile/clientChecklist";
import { approvalForDocument } from "@/lib/olivia/mobile/documentApproval";
import { minutesLeft, photoFailureReason } from "@/lib/olivia/mobile/photoTasks";
import { deadlineBadge, selectListGroups, unsubmittedNotice } from "@/lib/olivia/mobile/selectList";
import { cancelPhotoJob } from "@/lib/remote-jobs/cancelPhotoJob";
import { NAS_DISCONNECTED_MESSAGE } from "@/lib/remote-jobs/nasRoot";
import type { DailyWorkMemo } from "@/lib/olivia/dailyWorkMemo";

const NOW = Date.parse("2026-12-25T03:00:00Z");
afterEach(() => vi.unstubAllGlobals());

describe("업무", () => {
  const memo = { date: "2026-12-25", todayTasks: [{ id: "a", text: "견적 보내기" }], done: [], todo: [{ id: "t", text: "장비 점검", completed: false }], notes: "", calendarChecks: {}, savedAt: null } as unknown as DailyWorkMemo;
  it("체크는 PC 업무 카드의 같은 메모를 바꾼다", () => {
    const checked = todayWorkRows(memo)[0].toggle(memo);
    expect(checked).toMatchObject({ todayTasks: [], done: [{ id: "a", text: "견적 보내기" }] });
    expect(todayWorkRows(checked)[0].toggle(checked)).toMatchObject({ todayTasks: [{ id: "a" }], done: [] });
    expect(tomorrowWorkRows(memo)[0].toggle(memo).todo[0].completed).toBe(true);
    expect(addWork(memo, "todayTasks", " 전화하기 ").todayTasks.map(({ text }) => text)).toEqual(["견적 보내기", "전화하기"]);
  });
  it("일정에서 온 줄은 업무 카드의 일정 체크로 저장한다", () => {
    const [row] = todayWorkRows({ ...memo, todayTasks: [] }, [{ id: "c1", title: "촬영", completed: false }] as any);
    expect(row.toggle(memo).calendarChecks).toEqual({ c1: true });
  });
});

describe("채팅 안내", () => {
  it("날짜가 바뀔 때만 구분선을 넣는다", () => {
    const now = new Date(NOW);
    expect(chatDateLabel("2026-12-24T03:00:00Z", undefined, now)).toBe("어제");
    expect(chatDateLabel("2026-12-24T05:00:00Z", "2026-12-24T03:00:00Z", now)).toBe("");
  });
  it("NAS가 끊기고 돌아온 순간에만 안내가 바뀐다", () => {
    const lost = nextNasNotice(null, "error", "m1", NOW);
    expect(lost).toMatchObject({ state: "lost", anchorId: "m1" });
    expect(nextNasNotice(lost, "error", "m2", NOW)).toBe(lost);
    expect(nextNasNotice(lost, "unknown", "m2", NOW)).toBe(lost);
    expect(nextNasNotice(lost, "ok", "m3", NOW)).toMatchObject({ state: "back", anchorId: "m3" });
    expect(nextNasNotice(null, "ok", "m1", NOW)).toBeNull();
  });
});

describe("고객 체크리스트", () => {
  it("이미 만든 문서는 체크하고 그다음 줄을 지금 할 일로 둔다", () => {
    const steps = clientChecklist({ checks: {}, resourceIds: { quote: "q", contract: "c", conti: "k" }, resourceMeta: { contract: { createdAt: "2026-12-20T00:00:00Z" } } });
    expect(steps).toHaveLength(10);
    expect(steps.map(({ state }) => state)).toEqual(["done", "done", "done", "now", "todo", "todo", "todo", "todo", "todo", "todo"]);
    expect(steps[1].at).toBe("2026-12-20T00:00:00Z");
    expect(steps[3].manual).toEqual({ key: "shot", label: "촬영 끝남" });
  });
  it("승인하지 않은 견적서만 있으면 견적서 승인이 지금 할 일이다", () => {
    expect(clientChecklist({ resourceIds: { quote: "q" }, resourceMeta: { quote: { isApproved: false } } })[0].state).toBe("now");
  });
  it("모두 끝나면 지금 할 일이 없다", () => {
    const done = Object.fromEntries(["quote_approved", "contract_signed", "conti_shared", "shot", "sort_approved", "client_selected", "raw_approved", "retouched", "final_delivered", "reward"].map((key) => [key, { done: true }]));
    expect(clientChecklist({ checks: done }).every(({ state }) => state === "done")).toBe(true);
  });
});

describe("셀렉 목록", () => {
  const event = (patch = {}) => ({ status: "open" as const, deadline_at: "2026-12-30T09:00:00Z", people_count: 3, submitted_count: 1, ...patch });
  it("진행 중, 선택 끝남, 지난 것으로 나눈다", () => {
    const [open, complete, shared, closed, empty, old] = [event(), event({ submitted_count: 3 }), event({ access_mode: "project_shared", people_count: 0, shared_submitted_at: "2026-12-24T00:00:00Z" }),
      event({ status: "closed" }), event({ status: "closed", submitted_count: 0 }), event({ submitted_count: 3, raw_matched_at: "2026-11-01T00:00:00Z" })];
    const groups = selectListGroups([open, complete, shared, closed, empty, old], NOW);
    expect(groups.open).toEqual([open]);
    expect(groups.done).toEqual([complete, shared, closed]);
    expect(groups.rest).toEqual([empty, old]);
  });
  it("3일 이내 마감만 경고로 보인다", () => {
    expect(deadlineBadge("2026-12-28T09:00:00Z", NOW)).toEqual({ text: "마감 3일 전", urgent: true });
    expect(deadlineBadge("2026-12-29T09:00:00Z", NOW)).toEqual({ text: "마감 4일 전", urgent: false });
    expect(deadlineBadge("2026-12-24T09:00:00Z", NOW)).toEqual({ text: "마감 지남", urgent: true });
  });
  it("단체 안내문에는 이름과 링크만 넣는다", () => {
    const text = unsubmittedNotice({ title: "졸업앨범", deadline: "12월 30일", link: "https://example.test/pick/a", names: ["가나", "다라"] });
    expect(text).toContain("가나, 다라");
    expect(text).toContain("https://example.test/pick/a");
    expect(text).not.toContain("PIN");
  });
});

describe("문서 승인", () => {
  const approvals = [{ id: "1", related_id: "other", workflow_run_id: "run", approval_type: "contract" }, { id: "2", related_id: "mail-1", workflow_run_id: "run", approval_type: "quote", related_type: "mailing_queue" }];
  it("지금 보는 문서의 승인만 찾는다", () => {
    expect(approvalForDocument(approvals, { type: "quote", id: "q1", workflowRunId: "run" })?.id).toBe("2");
    expect(approvalForDocument(approvals, { type: "quote", id: "q1", workflowRunId: "other-run" })).toBeNull();
    expect(approvalForDocument(approvals, { type: "document", id: "d1", workflowRunId: "run" })).toBeNull();
  });
});

describe("사진 작업", () => {
  it("남은 시간은 지켜본 속도로만 말한다", () => {
    const marks = {};
    expect(minutesLeft(marks, "j", 100, 1100, NOW)).toBeNull();
    expect(minutesLeft(marks, "j", 105, 1100, NOW + 5_000)).toBeNull();
    expect(minutesLeft(marks, "j", 200, 1100, NOW + 60_000)).toBe(9);
    expect(minutesLeft(marks, "j", 3, 1100, NOW + 70_000)).toBeNull();
  });
  it("실패 이유를 사람 말로 바꾸고, 모르면 지어내지 않는다", () => {
    expect(photoFailureReason(NAS_DISCONNECTED_MESSAGE)).toContain("NAS가 연결돼 있지 않아");
    expect(photoFailureReason("ENOENT: no such file")).toContain("찾지 못했어요");
    expect(photoFailureReason("segfault 11")).toBe("작업이 멈췄어요 (segfault 11)");
    expect(photoFailureReason(null)).toBe("실패 이유가 기록되지 않았어요");
  });
  it("취소는 폴더의 실제 작업을 찾아 요청한다", async () => {
    const fetcher = vi.fn(async (url: string) => Response.json(url.includes("projectId") ? { ok: true, project: { job: { id: "job-1" } } } : { ok: true }));
    vi.stubGlobal("fetch", fetcher);
    await cancelPhotoJob({ projectId: "p1" });
    expect(fetcher.mock.calls.at(-1)).toEqual(["/api/remote-jobs?id=job-1", expect.objectContaining({ method: "DELETE" })]);
  });
});
