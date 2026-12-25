"use client";

import { createContext, useContext, useRef, type ReactNode, type RefObject } from "react";
import { useDailyWorkMemo } from "@/components/olivia-os/useDailyWorkMemo";
import {
  DAILY_WORK_ITEM_LENGTH, dailyWorkCalendarTime, isDailyWorkCalendarTaskDone,
  type DailyWorkMemo, type DailyWorkMemoView,
} from "@/lib/olivia/dailyWorkMemo";

type Work = ReturnType<typeof useDailyWorkMemo> & { taskTextDraft: RefObject<boolean> };
const WorkContext = createContext<Work | null>(null);

/** 홈의 숫자, 확인 시트, 업무 화면이 PC 업무 카드와 같은 메모 하나를 함께 쓴다. */
export function MobileWorkProvider({ children }: { children: ReactNode }) {
  const taskTextDraft = useRef(false);
  const work = useDailyWorkMemo(taskTextDraft);
  return <WorkContext.Provider value={{ ...work, taskTextDraft }}>{children}</WorkContext.Provider>;
}

export function useMobileWork() {
  const value = useContext(WorkContext);
  if (!value) throw new Error("useMobileWork must be used inside MobileWorkProvider");
  return value;
}

export type WorkRow = { key: string; text: string; done: boolean; carriedOver?: boolean; time?: string; toggle: (memo: DailyWorkMemo) => DailyWorkMemo };

type CalendarTasks = NonNullable<Work["calendar"]>["tasks"];

function calendarRow(task: CalendarTasks[number], memo: DailyWorkMemo, previousChecks?: DailyWorkMemoView["previousCalendarChecks"]): WorkRow {
  const done = isDailyWorkCalendarTaskDone(task, memo, previousChecks);
  const usual = previousChecks?.[task.id] ?? task.completed;
  return {
    key: `calendar:${task.id}`, text: task.title, done, time: dailyWorkCalendarTime(task),
    toggle: (current) => {
      const calendarChecks = { ...current.calendarChecks };
      if (!done === usual) delete calendarChecks[task.id];
      else calendarChecks[task.id] = !done;
      return { ...current, calendarChecks };
    },
  };
}

/** PC 업무 카드의 '오늘 할 일'과 같은 줄. 끝낸 것은 뒤로 간다. */
export function todayWorkRows(memo: DailyWorkMemo, tasks: CalendarTasks = [], previousChecks?: DailyWorkMemoView["previousCalendarChecks"]): WorkRow[] {
  const move = (from: "todayTasks" | "done", to: "todayTasks" | "done", id: string) => (current: DailyWorkMemo): DailyWorkMemo => {
    const item = current[from].find((row) => row.id === id);
    return item ? { ...current, [from]: current[from].filter((row) => row.id !== id), [to]: [...current[to], item] } : current;
  };
  const rows = [
    ...memo.todayTasks.map((item): WorkRow => ({ key: item.id, text: item.text, done: false, carriedOver: item.carriedOver, toggle: move("todayTasks", "done", item.id) })),
    ...tasks.map((task) => calendarRow(task, memo, previousChecks)),
    ...memo.done.map((item): WorkRow => ({ key: item.id, text: item.text, done: true, toggle: move("done", "todayTasks", item.id) })),
  ];
  return [...rows.filter(({ done }) => !done), ...rows.filter(({ done }) => done)];
}

export function tomorrowWorkRows(memo: DailyWorkMemo, tasks: CalendarTasks = []): WorkRow[] {
  return [
    ...memo.todo.map((item): WorkRow => ({
      key: item.id, text: item.text, done: item.completed, carriedOver: item.carriedOver,
      toggle: (current) => ({ ...current, todo: current.todo.map((row) => row.id === item.id ? { ...row, completed: !row.completed } : row) }),
    })),
    ...tasks.map((task) => calendarRow(task, memo)),
  ];
}

export function addWork(memo: DailyWorkMemo, list: "todayTasks" | "todo", value: string): DailyWorkMemo {
  const text = value.trim().slice(0, DAILY_WORK_ITEM_LENGTH);
  if (!text) return memo;
  const item = { id: globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`, text };
  return list === "todo"
    ? { ...memo, todo: [...memo.todo, { ...item, completed: false, carriedOver: false }] }
    : { ...memo, todayTasks: [...memo.todayTasks, item] };
}
