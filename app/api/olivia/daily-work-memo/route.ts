import { NextRequest, NextResponse } from "next/server";
import { isDailyWorkDate } from "@/lib/olivia/dailyWorkMemo";
import {
  dailyWorkMemoSchema,
  listDailyWorkMemoDates,
  readDailyWorkMemo,
  saveDailyWorkMemo,
} from "@/lib/olivia/dailyWorkMemoStorage";
import { buildOliviaRuntimeContext } from "@/lib/olivia/runtime/buildRuntimeContext";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

function memoError(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

export async function GET(request: NextRequest) {
  if (!isAdminSession(request)) return memoError("관리자 로그인이 필요합니다.", 401);
  const today = buildOliviaRuntimeContext().todayISO;
  const date = request.nextUrl.searchParams.get("date") ?? today;
  if (!isDailyWorkDate(date) || date > today) return memoError("올바른 메모 날짜를 선택해 주세요.", 400);
  try {
    const db = getSupabaseAdmin();
    const data = request.nextUrl.searchParams.has("history")
      ? { dates: (await listDailyWorkMemoDates(db)).filter(day => day < today) }
      : { memo: await readDailyWorkMemo(db, date, today) };
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[daily-work-memo] read failed", error);
    return memoError("하루 일과를 불러오지 못했어요.", 500);
  }
}

export async function PUT(request: NextRequest) {
  if (!isAdminSession(request)) return memoError("관리자 로그인이 필요합니다.", 401);
  const body = await request.json().catch(() => null);
  const draft = dailyWorkMemoSchema.safeParse(body?.memo);
  if (!draft.success || draft.data.date > buildOliviaRuntimeContext().todayISO) {
    return memoError("메모 내용과 날짜를 확인해 주세요.", 400);
  }
  try {
    const memo = await saveDailyWorkMemo(getSupabaseAdmin(), draft.data, {
      initialize: body.initialize === true,
      preserveTodayTasks: body.memo.todayTasks === undefined,
      preserveCalendarChecks: body.memo.calendarChecks === undefined,
    });
    return NextResponse.json({ memo });
  } catch (error) {
    console.error("[daily-work-memo] save failed", error);
    return memoError("하루 일과를 저장하지 못했어요.", 500);
  }
}
