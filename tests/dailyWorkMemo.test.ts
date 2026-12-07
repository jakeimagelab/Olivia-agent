import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getMenuBarTodos } from "@/app/api/daily-memo/todos.txt/route";
import { GET, PUT } from "@/app/api/olivia/daily-work-memo/route";
import { createDailyWorkMemo, moveDailyWorkTask, type DailyWorkCalendarTask, type DailyWorkMemo } from "@/lib/olivia/dailyWorkMemo";
import { hasDatabaseFastPath, resolveDatabaseFastPath } from "@/lib/olivia/v2/databaseFastPath";

vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => db }));

const bucket = "olivia-chat-attachments";
const objects = new Map<string, string>();
const calendarByDate = new Map<string, DailyWorkCalendarTask[]>();
const storageFetch = vi.fn<typeof fetch>(async (input, init) => {
  const url = new URL(String(input));
  if (url.pathname === "/rest/v1/calendar_tasks") {
    return Response.json(calendarByDate.get(url.searchParams.get("date")?.slice(3) ?? "") ?? []);
  }
  if (url.pathname === `/storage/v1/object/list/${bucket}`) {
    const { prefix, offset, limit } = JSON.parse(String(init?.body));
    return Response.json([...objects.keys()].sort().reverse()
      .filter(path => path.startsWith(`${prefix}/`)).slice(offset, offset + limit)
      .map(path => ({ name: path.slice(prefix.length + 1) })));
  }
  const prefix = `/storage/v1/object/${bucket}/`;
  if (!url.pathname.startsWith(prefix)) throw new Error(`Unexpected request: ${url.pathname}`);
  const path = url.pathname.slice(prefix.length);
  if (init?.method === "POST") {
    if (objects.has(path) && new Headers(init.headers).get("x-upsert") !== "true") {
      return Response.json({ code: "ResourceAlreadyExists", message: "The resource already exists" }, { status: 409 });
    }
    objects.set(path, Buffer.from(init.body as Buffer).toString());
    return Response.json({ Key: `${bucket}/${path}` });
  }
  const body = objects.get(path);
  return body === undefined
    ? Response.json({ statusCode: "404", message: "Object not found" }, { status: 400 })
    : new Response(body);
});

const db = createClient("https://storage.example.test", "test-key", {
  auth: { autoRefreshToken: false, persistSession: false },
  global: { fetch: storageFetch },
});

const endpoint = "http://localhost/api/olivia/daily-work-memo";
const cookie = { Cookie: "pc_admin_session=active" };
const date = "2026-12-04";
const yesterday = "2026-12-03";
const tomorrow = "2026-12-05";
const context = { recentActions: [], revision: 0 };
const appointment = { id: "10000000-0000-4000-8000-000000000001", time: "18:00:00", title: "촬영 일정", completed: false };
const tomorrowAppointment = { id: "10000000-0000-4000-8000-000000000002", time: null, title: "다음 날 미팅", completed: false };
type MemoDraft = Omit<DailyWorkMemo, "todayTasks" | "calendarChecks"> & Partial<Pick<DailyWorkMemo, "todayTasks" | "calendarChecks">>;

function get(query = "") {
  return GET(new NextRequest(`${endpoint}${query}`, { headers: cookie }));
}

function put(memo: MemoDraft, initialize = false) {
  return PUT(new NextRequest(endpoint, {
    method: "PUT",
    headers: { ...cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ memo, initialize }),
  }));
}

function yesterdayDraft(): DailyWorkMemo {
  return {
    ...createDailyWorkMemo(yesterday),
    done: [{ id: "done", text: "앨범 전달" }],
    todo: [
      { id: "pending", text: "보정본 확인", completed: false, carriedOver: false },
      { id: "checked", text: "예약 문의 답변", completed: true, carriedOver: false },
    ],
    notes: "장비 점검\n배터리 충전",
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-03T15:07:00Z"));
  objects.clear();
  calendarByDate.clear();
  calendarByDate.set(date, [appointment]);
  storageFetch.mockClear();
});

afterEach(() => vi.useRealTimers());

describe("하루 일과", () => {
  it("moves a task to the end of the other day's list and saves both changes together", async () => {
    const task = { id: "review", text: "사진 확인", carriedOver: true };
    const nextTask = { id: "deliver", text: "사진 전달", completed: false, carriedOver: false };
    const memo = { ...createDailyWorkMemo(date), todayTasks: [task], todo: [nextTask] };
    const moved = moveDailyWorkTask(memo, "todayTasks", task.id);
    expect(moved.todayTasks).toEqual([]);
    expect(moved.todo).toEqual([nextTask, { ...task, completed: false }]);
    expect((await put(moved)).ok).toBe(true);

    const { memo: stored } = await (await get()).json() as { memo: DailyWorkMemo };
    const returned = moveDailyWorkTask(stored, "todo", task.id);
    expect(returned.todayTasks).toEqual([task]);
    expect(returned.todo).toEqual([nextTask]);
    expect(moveDailyWorkTask(returned, "todo", task.id)).toBe(returned);
  });

  it("keeps a moved completed task checked on either day", () => {
    const task = { id: "done", text: "앨범 전달", carriedOver: false };
    const memo = { ...createDailyWorkMemo(date), done: [task] };
    const moved = moveDailyWorkTask(memo, "done", task.id);
    expect(moved.done).toEqual([]);
    expect(moved.todo).toEqual([{ ...task, completed: true }]);
    expect(moveDailyWorkTask(moved, "todo", task.id)).toEqual(memo);
  });

  it("stores one memo per calendar date and lists saved past dates", async () => {
    expect((await put(yesterdayDraft())).status).toBe(200);
    expect((await put({ ...createDailyWorkMemo(date), notes: "첫 번째 저장" })).ok).toBe(true);
    expect((await put({ ...createDailyWorkMemo(date), notes: "수정\n두 번째 줄" })).ok).toBe(true);

    const { memo } = await (await get(`?date=${date}`)).json();
    expect(memo).toMatchObject({ date, notes: "수정\n두 번째 줄", savedAt: "2026-12-03T15:07:00.000Z" });
    expect(objects.size).toBe(2);
    expect(await (await get("?history=1")).json()).toEqual({ dates: [yesterday] });
    expect((await (await get(`?date=${yesterday}`)).json()).memo.notes).toBe("장비 점검\n배터리 충전");
  });

  it("opens older completed records and preserves pending work when an older editor saves", async () => {
    const oldMemo = {
      date,
      done: [{ id: "done", text: "이미 끝낸 일" }],
      todo: [],
      notes: "",
      savedAt: "2026-12-03T15:00:00.000Z",
    };
    objects.set(`daily-work-memos/${date}.json`, JSON.stringify(oldMemo));
    expect((await (await get()).json()).memo).toEqual({ ...oldMemo, todayTasks: [], calendarChecks: {} });

    const todayTasks = [{ id: "pending", text: "오늘 추가한 일" }];
    const calendarChecks = { [appointment.id]: true };
    expect((await put({ ...oldMemo, todayTasks, calendarChecks })).ok).toBe(true);
    expect((await put({ ...oldMemo, notes: "메모 수정" })).ok).toBe(true);
    expect((await (await get()).json()).memo).toMatchObject({ todayTasks, calendarChecks, done: oldMemo.done, notes: "메모 수정" });
  });

  it("rolls unfinished tasks into the new Seoul day and initializes it once", async () => {
    vi.setSystemTime(new Date("2026-12-03T14:59:59Z"));
    await put(yesterdayDraft());
    expect((await (await get()).json()).memo.date).toBe(yesterday);

    vi.setSystemTime(new Date("2026-12-03T15:00:00Z"));
    const { memo } = await (await get()).json();
    expect(memo).toEqual({
      date, todayTasks: [], calendarChecks: {}, done: [], todo: [{ id: "pending", text: "보정본 확인", completed: false, carriedOver: true }], notes: "", savedAt: null,
    });
    expect(objects.size).toBe(1);
    expect((await put(memo, true)).ok).toBe(true);
    await put({ ...memo, notes: "오늘 추가한 메모" });
    expect((await put(memo, true)).ok).toBe(true);
    expect((await (await get()).json()).memo).toMatchObject({ todo: memo.todo, notes: "오늘 추가한 메모" });
  });

  it("carries unfinished today tasks into the next Seoul day's today list until completed", async () => {
    calendarByDate.clear();
    const unfinished = { id: "unfinished", text: "사진 보정 마무리" };
    const finished = { id: "finished", text: "촬영 장비 정리" };
    vi.setSystemTime(new Date("2026-12-03T14:59:59Z"));
    expect((await put({ ...createDailyWorkMemo(yesterday), todayTasks: [unfinished], done: [finished] })).ok).toBe(true);

    vi.setSystemTime(new Date("2026-12-03T15:00:00Z"));
    const { memo } = await (await get()).json();
    const carried = { ...unfinished, carriedOver: true };
    expect(memo).toMatchObject({ date, todayTasks: [carried], done: [], todo: [], savedAt: null });
    expect(await resolveDatabaseFastPath(db, "오늘 할 일 뭐야?", context, date)).toContain("사진 보정 마무리 (이월)");
    expect((await (await get(`?date=${yesterday}`)).json()).memo).toMatchObject({ todayTasks: [unfinished], done: [finished] });

    expect((await put(memo, true)).ok).toBe(true);
    expect((await (await get()).json()).memo.todayTasks).toEqual([carried]);
    expect((await put({ ...memo, todayTasks: [], done: [carried] })).ok).toBe(true);
    expect((await (await put(memo, true)).json()).memo.todayTasks).toEqual([]);

    vi.setSystemTime(new Date("2026-12-04T15:00:00Z"));
    expect((await (await get()).json()).memo).toMatchObject({ date: tomorrow, todayTasks: [], done: [] });
  });

  it("rejects unauthorized reads and writes and invalid or future dates", async () => {
    expect((await GET(new NextRequest(endpoint))).status).toBe(401);
    expect((await PUT(new NextRequest(endpoint, { method: "PUT" }))).status).toBe(401);
    expect((await get("?date=2026-02-30")).status).toBe(400);
    expect((await put(createDailyWorkMemo("2026-12-05"))).status).toBe(400);
    expect(storageFetch).not.toHaveBeenCalled();
  });

  it("answers Olivia memo questions read-only and keeps the calendar question working", async () => {
    await put(yesterdayDraft());
    const { memo } = await (await get()).json();
    await put({
      ...memo,
      todayTasks: [{ id: "planned", text: "오늘 보고서 작성" }],
      done: [{ id: "done-today", text: "오늘 회의 완료" }],
    });
    storageFetch.mockClear();
    const answer = (message: string) => resolveDatabaseFastPath(db, message, context, date);
    for (const message of ["어제 뭐 했지?", "오늘 할 일 뭐야?", "12월 3일 메모 보여줘"]) {
      expect(hasDatabaseFastPath(message)).toBe(true);
    }
    expect(await answer("어제 뭐 했지?")).toContain("앨범 전달");
    expect(await answer("오늘 할 일 뭐야?")).toContain("오늘 보고서 작성");
    expect(await answer("오늘 뭐 했지?")).toContain("오늘 회의 완료");
    expect(await answer("내일 할 일 뭐야?")).toContain("보정본 확인 (어제에서 이월)");
    expect(await answer("12월 3일 메모 보여줘")).toContain("장비 점검\n배터리 충전");
    expect(await answer("오늘 일정 알려줘")).toContain("18:00:00 촬영 일정");
    expect(await answer("12월 3일 메모 수정해 줘")).toBeNull();
    expect(hasDatabaseFastPath("어제 뭐 했지?", false)).toBe(false);
    expect(objects.size).toBe(2);
    expect(storageFetch.mock.calls.some(([path, init]) => init?.method === "POST" && !String(path).includes("/list/"))).toBe(false);
  });

  it("shows dated calendar events in memo replies and stores checks without copying events", async () => {
    calendarByDate.set(yesterday, [{ ...appointment, title: "전날 미팅" }]);
    const answer = (message: string) => resolveDatabaseFastPath(db, message, context, date);
    expect(await answer("오늘 할 일 뭐야?")).toContain("18:00 촬영 일정");
    expect(await answer("오늘 할 일 뭐야?")).not.toContain("전날 미팅");
    expect(objects.size).toBe(0);

    const today = { ...createDailyWorkMemo(date), calendarChecks: { [appointment.id]: true } };
    expect((await put(today)).ok).toBe(true);
    expect((await (await get()).json()).memo).toMatchObject({ calendarChecks: today.calendarChecks, todayTasks: [], done: [] });
    expect(await answer("오늘 뭐 했지?")).toContain("18:00 촬영 일정");
    expect(await answer("오늘 할 일 뭐야?")).not.toContain("촬영 일정");

    calendarByDate.set(date, [{ ...appointment, title: "촬영 시간 변경", time: "19:00:00" }]);
    expect(await answer("오늘 뭐 했지?")).toContain("19:00 촬영 시간 변경");
    expect(await answer("어제 뭐 했지?")).not.toContain("촬영 시간 변경");
    expect(calendarByDate.get(date)?.[0].completed).toBe(false);
    expect(storageFetch.mock.calls.filter(([request]) => String(request).includes("/rest/v1/calendar_tasks"))
      .every(([, init]) => init?.method === "GET")).toBe(true);
  });

  it("includes next-day calendar entries alongside manual tomorrow tasks", async () => {
    calendarByDate.set(tomorrow, [tomorrowAppointment]);
    const answer = (message: string) => resolveDatabaseFastPath(db, message, context, date);
    expect(await answer("내일 할 일 뭐야?")).toContain("종일 다음 날 미팅");
    expect(await answer("오늘 할 일 뭐야?")).not.toContain("다음 날 미팅");
    expect(objects.size).toBe(0);

    const todo = [{ id: "manual", text: "장비 챙기기", completed: false, carriedOver: false }];
    expect((await put({ ...createDailyWorkMemo(date), todo })).ok).toBe(true);
    const response = await answer("내일 할 일 뭐야?");
    expect(response).toContain("장비 챙기기");
    expect(response).toContain("종일 다음 날 미팅");
    expect(response).not.toContain("촬영 일정");
    expect(await answer("하루 일과")).toContain("내일 할 일\n- 장비 챙기기\n- 종일 다음 날 미팅");
  });

  it("keeps a linked event checked when its date becomes today", async () => {
    calendarByDate.set(tomorrow, [tomorrowAppointment]);
    const calendarChecks = { [tomorrowAppointment.id]: true };
    expect((await put({ ...createDailyWorkMemo(date), calendarChecks })).ok).toBe(true);
    expect(await resolveDatabaseFastPath(db, "내일 할 일 뭐야?", context, date)).not.toContain("다음 날 미팅");

    vi.setSystemTime(new Date("2026-12-04T15:00:00Z"));
    const { memo, previousCalendarChecks } = await (await get()).json();
    const answer = (message: string) => resolveDatabaseFastPath(db, message, context, tomorrow);
    expect(memo).toMatchObject({ date: tomorrow, calendarChecks: {} });
    expect(previousCalendarChecks).toEqual(calendarChecks);
    expect(await answer("오늘 뭐 했지?")).toContain("종일 다음 날 미팅");

    expect((await put({ ...memo, calendarChecks: { [tomorrowAppointment.id]: false } })).ok).toBe(true);
    expect(await answer("오늘 할 일 뭐야?")).toContain("종일 다음 날 미팅");
    expect(calendarByDate.get(tomorrow)?.[0].completed).toBe(false);
  });
});

describe("하루 일과 메뉴바 목록", () => {
  const token = "local-test-token";

  beforeEach(() => {
    vi.stubEnv("OLIVIA_MENUBAR_TOKEN", token);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function getTodos(authorization?: string) {
    return getMenuBarTodos(new Request("http://localhost/api/daily-memo/todos.txt", {
      headers: authorization ? { Authorization: authorization } : {},
    }));
  }

  it("requires the configured bearer token before reading storage", async () => {
    expect((await getTodos()).status).toBe(401);
    expect((await getTodos("Bearer local-test-other")).status).toBe(401);
    expect((await getTodos(`Basic ${token}`)).status).toBe(401);
    vi.stubEnv("OLIVIA_MENUBAR_TOKEN", undefined);
    expect((await getTodos(`Bearer ${token}`)).status).toBe(401);
    expect(storageFetch).not.toHaveBeenCalled();
  });

  it("returns only open tomorrow items from the Seoul date as UTF-8 text", async () => {
    expect((await put(yesterdayDraft())).ok).toBe(true);
    expect((await put({
      ...createDailyWorkMemo(date),
      todayTasks: [{ id: "today", text: "오늘 할 일" }],
      todo: [
        { id: "carry", text: "JPG정리 | 승인\r\n확인", completed: false, carriedOver: true },
        { id: "done", text: "끝낸 일", completed: true, carriedOver: false },
        { id: "next", text: "WCD송년회 보정본\n1차 전달", completed: false, carriedOver: false },
      ],
      notes: "개인 메모",
    })).ok).toBe(true);
    storageFetch.mockClear();

    const response = await getTodos(`Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.text()).toBe("2\n[이월] JPG정리 / 승인 확인\nWCD송년회 보정본 1차 전달");
    expect(storageFetch).toHaveBeenCalledTimes(1);
    expect(storageFetch.mock.calls[0][1]?.method).toBe("GET");
  });

  it("returns exactly zero when today's memo does not exist", async () => {
    expect((await put(yesterdayDraft())).ok).toBe(true);
    const response = await getTodos(`Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("0");
  });
});
