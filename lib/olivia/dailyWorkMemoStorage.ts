import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { OLIVIA_ATTACHMENT_BUCKET } from "./chatAttachments";
import {
  createDailyWorkMemo,
  DAILY_WORK_ITEM_LENGTH,
  DAILY_WORK_NOTES_LENGTH,
  isDailyWorkDate,
  shiftDailyWorkDate,
  type DailyWorkMemo,
  type DailyWorkMemoView,
} from "./dailyWorkMemo";

const FOLDER = "daily-work-memos";
const PAGE_SIZE = 100;
const item = z.object({
  id: z.string().min(1).max(80),
  text: z.string().trim().min(1).max(DAILY_WORK_ITEM_LENGTH),
  carriedOver: z.boolean().optional(),
});
export const dailyWorkMemoSchema = z.object({
  date: z.string().refine(isDailyWorkDate),
  todayTasks: z.array(item).default([]),
  calendarChecks: z.record(z.uuid(), z.boolean()).default({}),
  done: z.array(item),
  todo: z.array(item.extend({ completed: z.boolean(), carriedOver: z.boolean() })),
  notes: z.string().max(DAILY_WORK_NOTES_LENGTH),
  savedAt: z.iso.datetime().nullable(),
});

function memoPath(date: string) {
  return `${FOLDER}/${date}.json`;
}

export async function readStoredMemo(db: SupabaseClient, date: string): Promise<DailyWorkMemo | null> {
  const { data, error } = await db.storage.from(OLIVIA_ATTACHMENT_BUCKET)
    .download(memoPath(date), {}, { cache: "no-store" });
  if (error) {
    if (error.statusCode === "NoSuchKey" || (error.statusCode === "404" && /object not found/i.test(error.message))) return null;
    throw error;
  }
  return dailyWorkMemoSchema.parse(JSON.parse(await data.text()));
}

export async function listDailyWorkMemoDates(db: SupabaseClient, firstBefore?: string) {
  const dates: string[] = [];
  const bucket = db.storage.from(OLIVIA_ATTACHMENT_BUCKET);
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await bucket.list(FOLDER, {
      limit: PAGE_SIZE,
      offset,
      sortBy: { column: "name", order: "desc" },
    });
    if (error) throw error;
    for (const { name } of data) {
      const date = name.slice(0, -5);
      if (!name.endsWith(".json") || !isDailyWorkDate(date)) continue;
      if (firstBefore && date >= firstBefore) continue;
      dates.push(date);
      if (firstBefore) return dates;
    }
    if (data.length < PAGE_SIZE) return dates;
  }
}

export async function readDailyWorkMemo(db: SupabaseClient, date: string, today: string): Promise<DailyWorkMemoView> {
  const [saved, yesterday] = await Promise.all([
    readStoredMemo(db, date),
    readStoredMemo(db, shiftDailyWorkDate(date, -1)),
  ]);
  let previous = yesterday;
  if (!saved && !previous && date === today) {
    // The latest memo still holds unfinished tasks after several days away.
    const [previousDate] = await listDailyWorkMemoDates(db, date);
    if (previousDate) previous = await readStoredMemo(db, previousDate);
  }
  return {
    memo: saved ?? createDailyWorkMemo(date, date === today ? previous : null),
    previousCalendarChecks: yesterday?.calendarChecks ?? {},
  };
}

export async function saveDailyWorkMemo(
  db: SupabaseClient,
  draft: DailyWorkMemo,
  { initialize, preserveTodayTasks, preserveCalendarChecks }: {
    initialize: boolean;
    preserveTodayTasks: boolean;
    preserveCalendarChecks: boolean;
  },
) {
  const stored = !initialize && (preserveTodayTasks || preserveCalendarChecks) ? await readStoredMemo(db, draft.date) : null;
  const memo = {
    ...draft,
    todayTasks: preserveTodayTasks && stored ? stored.todayTasks : draft.todayTasks,
    calendarChecks: preserveCalendarChecks && stored ? stored.calendarChecks : draft.calendarChecks,
    savedAt: new Date().toISOString(),
  };
  const { error } = await db.storage.from(OLIVIA_ATTACHMENT_BUCKET).upload(memoPath(memo.date), Buffer.from(JSON.stringify(memo)), {
    cacheControl: "0",
    contentType: "application/octet-stream",
    upsert: !initialize,
  });
  if (!error) return memo;
  // A second window can initialize the same day while the first one is editing it.
  if (initialize && (error.status === 409 || /^(409|Duplicate|ResourceAlreadyExists|KeyAlreadyExists)$/.test(error.statusCode ?? ""))) {
    const saved = await readStoredMemo(db, memo.date);
    if (saved) return saved;
  }
  throw error;
}
