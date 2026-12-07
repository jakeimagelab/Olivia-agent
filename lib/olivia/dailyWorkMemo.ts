import { weekdayKoForDate } from "./runtime/buildRuntimeContext";

export const DAILY_WORK_ITEM_LENGTH = 500;
export const DAILY_WORK_NOTES_LENGTH = 20_000;

export type DailyWorkItem = { id: string; text: string; carriedOver?: boolean };

export type DailyWorkCalendarTask = {
  id: string;
  title: string;
  time: string | null;
  completed: boolean;
};

export type DailyWorkTodo = DailyWorkItem & {
  completed: boolean;
  carriedOver: boolean;
};

export type DailyWorkMemo = {
  date: string;
  todayTasks: DailyWorkItem[];
  calendarChecks: Record<string, boolean>;
  done: DailyWorkItem[];
  todo: DailyWorkTodo[];
  notes: string;
  savedAt: string | null;
};

export type DailyWorkMemoView = {
  memo: DailyWorkMemo;
  previousCalendarChecks: DailyWorkMemo["calendarChecks"];
};

export type DailyWorkTaskList = "todayTasks" | "done" | "todo";

export function moveDailyWorkTask(memo: DailyWorkMemo, from: DailyWorkTaskList, taskId: string): DailyWorkMemo {
  if (from === "todo") {
    const task = memo.todo.find(item => item.id === taskId);
    if (!task || memo.todayTasks.some(item => item.id === taskId) || memo.done.some(item => item.id === taskId)) return memo;
    const { completed, ...work } = task;
    const destination = completed ? "done" : "todayTasks";
    return {
      ...memo,
      todo: memo.todo.filter(item => item.id !== taskId),
      [destination]: [...memo[destination], work],
    };
  }

  const task = memo[from].find(item => item.id === taskId);
  if (!task || memo.todo.some(item => item.id === taskId)) return memo;
  return {
    ...memo,
    [from]: memo[from].filter(item => item.id !== taskId),
    todo: [...memo.todo, { ...task, completed: from === "done", carriedOver: task.carriedOver ?? false }],
  };
}

export function isDailyWorkCalendarTaskDone(
  task: DailyWorkCalendarTask,
  memo: DailyWorkMemo,
  previousCalendarChecks?: DailyWorkMemo["calendarChecks"],
) {
  return memo.calendarChecks?.[task.id] ?? previousCalendarChecks?.[task.id] ?? task.completed;
}

export function dailyWorkCalendarTime(task: DailyWorkCalendarTask) {
  return task.time?.slice(0, 5) || "종일";
}

export function isDailyWorkDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function shiftDailyWorkDate(value: string, days: number) {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function formatDailyWorkDate(value: string, withYear = false) {
  const [year, month, day] = value.split("-").map(Number);
  return `${withYear ? `${year}년 ` : ""}${month}월 ${day}일 ${weekdayKoForDate(value)}`;
}

export function createDailyWorkMemo(date: string, previous?: DailyWorkMemo | null): DailyWorkMemo {
  return {
    date,
    todayTasks: previous?.todayTasks.map(item => ({ ...item, carriedOver: true })) ?? [],
    calendarChecks: {},
    done: [],
    todo: previous?.todo.filter(item => !item.completed).map(item => ({ ...item, carriedOver: true })) ?? [],
    notes: "",
    savedAt: null,
  };
}
