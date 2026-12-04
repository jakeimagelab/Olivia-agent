import type { SupabaseClient } from "@supabase/supabase-js";
import {
  dailyWorkCalendarTime,
  formatDailyWorkDate,
  isDailyWorkCalendarTaskDone,
  isDailyWorkDate,
  shiftDailyWorkDate,
  type DailyWorkCalendarTask,
} from "./dailyWorkMemo";
import { readDailyWorkMemo } from "./dailyWorkMemoStorage";

type MemoQuery = {
  date: number | string | { month: string; day: string; year?: string };
  section: "all" | "done" | "todayTasks" | "tomorrowTasks";
};

const MEMO_REQUEST = /^(?:하루\s*일과(?:\s*메모)?|메모)(?:를|는)?(?:\s*(?:보여\s*(?:줘(?:요)?|주세요)|알려\s*(?:줘(?:요)?|주세요)))?$/;
const DONE_REQUEST = /^(?:(?:뭐|무엇을)\s*했(?:지|어(?:요)?|나요)|한\s*일(?:을|은)?(?:\s*(?:뭐(?:야|예요)|알려\s*(?:줘(?:요)?|주세요)))?)$/;
const TODO_REQUEST = /^할\s*일(?:이|은|을)?(?:\s*(?:뭐(?:야|예요|가\s*있어)|알려\s*(?:줘(?:요)?|주세요)))?$/;
const DAY_OFFSETS = { 어제: -1, 오늘: 0, 내일: 1 } as const;

export function parseDailyWorkMemoQuery(message: string): MemoQuery | null {
  const text = message.normalize("NFC").trim().replace(/[?？!.。]+$/, "").trimEnd();
  const relative = /^(어제|오늘|내일)의?\s*(.+)$/.exec(text);
  if (relative) {
    const day = relative[1] as keyof typeof DAY_OFFSETS;
    const date = DAY_OFFSETS[day];
    const request = relative[2];
    if (MEMO_REQUEST.test(request)) return { date, section: "all" };
    if (DONE_REQUEST.test(request)) return { date, section: "done" };
    if (TODO_REQUEST.test(request)) return day === "내일"
      ? { date: 0, section: "tomorrowTasks" }
      : { date, section: "todayTasks" };
  }

  const iso = /^(\d{4}-\d{2}-\d{2})\s*(.+)$/.exec(text);
  if (iso && MEMO_REQUEST.test(iso[2])) return { date: iso[1], section: "all" };
  const absolute = /^(?:(\d{4})년\s*)?(\d{1,2})월\s*(\d{1,2})일의?\s*(.+)$/.exec(text);
  if (absolute && MEMO_REQUEST.test(absolute[4])) {
    const [, year, month, day] = absolute;
    return { date: { year, month, day }, section: "all" };
  }
  return MEMO_REQUEST.test(text) && text.startsWith("하루") ? { date: 0, section: "all" } : null;
}

function resolveMemoDate(requested: MemoQuery["date"], today: string) {
  if (typeof requested === "number") return shiftDailyWorkDate(today, requested);
  if (typeof requested === "string") return requested;
  const year = requested.year ?? today.slice(0, 4);
  const monthDay = `${requested.month.padStart(2, "0")}-${requested.day.padStart(2, "0")}`;
  const date = `${year}-${monthDay}`;
  return !requested.year && date > today ? `${Number(year) - 1}-${monthDay}` : date;
}

async function readCalendarTasks(db: SupabaseClient, date: string): Promise<DailyWorkCalendarTask[]> {
  const { data, error } = await db.from("calendar_tasks").select("id,title,time,completed")
    .eq("date", date).order("time", { ascending: true, nullsFirst: false }).order("id");
  if (error) console.warn("[daily-work-memo] calendar read failed", error.code);
  return data ?? [];
}

export async function answerDailyWorkMemo(db: SupabaseClient, query: MemoQuery, today: string) {
  const date = resolveMemoDate(query.date, today);
  if (!isDailyWorkDate(date)) return "메모를 확인할 날짜를 다시 알려 주세요.";
  const title = `${formatDailyWorkDate(date, date.slice(0, 4) !== today.slice(0, 4))} 하루 일과`;
  if (date > today) return `${title} 메모는 아직 없어요.`;
  try {
    const includeTomorrow = query.section === "all" || query.section === "tomorrowTasks";
    const [{ memo, previousCalendarChecks }, calendarTasks, tomorrowCalendar] = await Promise.all([
      readDailyWorkMemo(db, date, today),
      query.section === "tomorrowTasks" ? [] : readCalendarTasks(db, date),
      includeTomorrow ? readCalendarTasks(db, shiftDailyWorkDate(date, 1)) : [],
    ]);
    const tomorrowItems = [...memo.todo, ...tomorrowCalendar.map(task => ({
      text: `${dailyWorkCalendarTime(task)} ${task.title}`,
      completed: isDailyWorkCalendarTaskDone(task, memo),
      carriedOver: false,
    }))];
    if (!memo.savedAt && memo.todayTasks.length === 0 && tomorrowItems.length === 0 && calendarTasks.length === 0) {
      return `${title} 메모는 아직 없어요.`;
    }
    const todayTasks = memo.todayTasks.map(({ text, carriedOver }) => `- ${text}${carriedOver ? " (이월)" : ""}`);
    const done = memo.done.map(({ text }) => `- ${text}`);
    for (const task of calendarTasks) {
      const list = isDailyWorkCalendarTaskDone(task, memo, previousCalendarChecks) ? done : todayTasks;
      list.push(`- ${dailyWorkCalendarTime(task)} ${task.title}`);
    }
    if (query.section === "done") {
      return done.length ? `${title}에 기록한 일은 ${done.length}개예요.\n${done.join("\n")}` : `${title}에 기록한 일이 없어요.`;
    }
    if (query.section === "todayTasks" || query.section === "tomorrowTasks") {
      const askingToday = query.section === "todayTasks";
      const label = askingToday ? "오늘 할 일" : "내일 할 일";
      const tasks = askingToday ? todayTasks : tomorrowItems.filter(item => !item.completed)
        .map(item => `- ${item.text}${item.carriedOver ? " (어제에서 이월)" : ""}`);
      return tasks.length
        ? `${title}에 남은 ${label}은 ${tasks.length}개예요.\n${tasks.join("\n")}`
        : `${title}에 남은 ${label}이 없어요.`;
    }
    const todo = tomorrowItems.map(item => `- ${item.text}${item.completed ? " (완료)" : item.carriedOver ? " (어제에서 이월)" : ""}`);
    return [
      title,
      `오늘 할 일\n${todayTasks.join("\n") || "기록 없음"}`,
      `오늘 한 일\n${done.join("\n") || "기록 없음"}`,
      `내일 할 일\n${todo.join("\n") || "기록 없음"}`,
      `메모 · 이슈\n${memo.notes.trim() || "기록 없음"}`,
    ].join("\n\n");
  } catch (error) {
    console.error("[daily-work-memo] chat read failed", error);
    return "하루 일과 메모를 불러오지 못했어요. 잠시 후 다시 물어봐 주세요.";
  }
}
