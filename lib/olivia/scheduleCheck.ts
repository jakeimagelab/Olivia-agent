import type { SupabaseClient } from "@supabase/supabase-js";
import { isDailyWorkCalendarTaskDone, createDailyWorkMemo, shiftDailyWorkDate, type DailyWorkMemo } from "./dailyWorkMemo";
import { withoutDismissed } from "./homeDismissals";
import { readStoredMemo, saveDailyWorkMemo } from "./dailyWorkMemoStorage";

export type ScheduleTask = {
  id: string;
  title: string;
  date: string;
  time: string | null;
  end_time: string | null;
  completed: boolean;
};

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// 일정 화면도 종료 시간을 비우면 시작 1시간 뒤로 채운다.
const DEFAULT_LENGTH_MS = 60 * MINUTE_MS;

function clockMs(value: string | null | undefined) {
  const match = /^(\d{1,2}):(\d{2})/u.exec(value ?? "");
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour <= 24 && minute <= 59 ? (hour * 60 + minute) * MINUTE_MS : undefined;
}

/** 일정이 끝나는 시각(한국 시간 기준). 시간이 없는 종일 일정은 그날이 끝날 때 끝난다. */
export function scheduleEndsAt(task: Pick<ScheduleTask, "date" | "time" | "end_time">): number {
  const day = Date.parse(`${task.date.slice(0, 10)}T00:00:00+09:00`);
  const start = clockMs(task.time);
  const end = clockMs(task.end_time);
  if (end !== undefined) return day + end + (start !== undefined && end <= start ? DAY_MS : 0);
  return day + (start !== undefined ? start + DEFAULT_LENGTH_MS : DAY_MS);
}

type MemoByDate = Map<string, DailyWorkMemo | null>;

async function readMemos(db: SupabaseClient, dates: string[]): Promise<MemoByDate> {
  const entries = await Promise.all([...new Set(dates)].map(async (date) => [date, await readStoredMemo(db, date)] as const));
  return new Map(entries);
}

/** 업무 카드의 체크가 일정의 완료 값보다 우선한다(업무 카드와 같은 규칙). */
export function isScheduleDone(task: ScheduleTask, memos: MemoByDate) {
  const memo = memos.get(task.date) ?? createDailyWorkMemo(task.date);
  return isDailyWorkCalendarTaskDone(task, memo, memos.get(shiftDailyWorkDate(task.date, -1))?.calendarChecks);
}

export async function applyScheduleChecks<T extends ScheduleTask>(db: SupabaseClient, tasks: T[]): Promise<T[]> {
  if (!tasks.length) return tasks;
  const memos = await readMemos(db, tasks.flatMap(({ date }) => [date, shiftDailyWorkDate(date, -1)]));
  return tasks.map((task) => ({ ...task, completed: isScheduleDone(task, memos) }));
}

/** 어제·오늘 일정 중 끝날 시각이 지났는데 체크하지 않은 것. "안 했음"으로 닫은 일정은 뺀다. */
export async function findOverdueSchedules(db: SupabaseClient, today: string, now = Date.now()): Promise<ScheduleTask[]> {
  const { data, error } = await db.from("calendar_tasks")
    .select("id,title,date,time,end_time,completed,location,category,memo")
    .in("date", [shiftDailyWorkDate(today, -1), today])
    .order("date", { ascending: true })
    .order("time", { ascending: true, nullsFirst: false });
  if (error) throw new Error(`일정 조회 실패: ${error.message}`);
  const ended = ((data ?? []) as ScheduleTask[]).filter((task) => scheduleEndsAt(task) <= now);
  return withoutDismissed(db, "schedule.not_done", (await applyScheduleChecks(db, ended)).filter((task) => !task.completed));
}

/** 일정 완료 값과 업무 카드에 따로 저장된 체크를 함께 바꾼다. */
export async function setScheduleCompleted(db: SupabaseClient, id: string, completed: boolean): Promise<ScheduleTask | null> {
  const { data, error } = await db.from("calendar_tasks")
    .update({ completed, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("id,title,date,time,end_time,completed")
    .maybeSingle();
  if (error) throw new Error(`일정 체크 저장 실패: ${error.message}`);
  if (!data) return null;
  const task = data as ScheduleTask;
  for (const date of [task.date, shiftDailyWorkDate(task.date, -1)]) {
    const memo = await readStoredMemo(db, date);
    const checked = memo?.calendarChecks[id];
    if (!memo || checked === undefined || checked === completed) continue;
    await saveDailyWorkMemo(db, { ...memo, calendarChecks: { ...memo.calendarChecks, [id]: completed } },
      { initialize: false, preserveTodayTasks: false, preserveCalendarChecks: false });
  }
  return task;
}
