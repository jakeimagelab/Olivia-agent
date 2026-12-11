"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { shiftDailyWorkDate, type DailyWorkCalendarTask, type DailyWorkMemo, type DailyWorkMemoView } from "@/lib/olivia/dailyWorkMemo";
import { buildOliviaRuntimeContext } from "@/lib/olivia/runtime/buildRuntimeContext";

const MEMO_API = "/api/olivia/daily-work-memo";
const AUTOSAVE_MS = 2000;
const MEMO_SYNC_MS = 15_000;

type Editor = DailyWorkMemoView & { change: "clean" | "rollover" | "edited" };
type MemoHistory = { dates: string[] } | { error: string };
type CalendarState = { date: string; tasks: DailyWorkCalendarTask[]; error?: boolean };

async function requestMemo<T>(query: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${MEMO_API}${query}`, { cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "업무 요청을 처리하지 못했어요.");
  return data;
}

export function useDailyWorkMemo(taskTextDraft: RefObject<boolean>) {
  const [today, setToday] = useState(() => buildOliviaRuntimeContext().todayISO);
  const [date, setDate] = useState(today);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [calendar, setCalendar] = useState<CalendarState | null>(null);
  const [tomorrowCalendar, setTomorrowCalendar] = useState<CalendarState | null>(null);
  const tomorrowDate = shiftDailyWorkDate(date, 1);
  const [loadingError, setLoadingError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [reloadCount, setReloadCount] = useState(0);
  const [saving, setSaving] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<MemoHistory | null>(null);
  const latest = useRef<Editor | null>(null);
  const saveQueue = useRef(Promise.resolve(true));
  const navigating = useRef(false);
  const writing = useRef(false);

  const replaceEditor = useCallback((next: Editor | null) => {
    latest.current = next;
    setEditor(next);
  }, []);

  useEffect(() => {
    let pending: AbortController | undefined;

    async function refreshMemo() {
      const current = latest.current;
      if (pending || writing.current || navigating.current || taskTextDraft.current || current?.change === "edited") return;
      const request = new AbortController();
      pending = request;
      try {
        const { memo, previousCalendarChecks = {} } = await requestMemo<DailyWorkMemoView>("?date=" + date, { signal: request.signal });
        if (request.signal.aborted || latest.current !== current || writing.current || navigating.current || taskTextDraft.current) return;
        if (current?.memo.savedAt && (!memo.savedAt || memo.savedAt < current.memo.savedAt)) return;
        const hasCarryover = !memo.savedAt && (memo.todayTasks.length > 0 || memo.todo.length > 0);
        replaceEditor({ memo, previousCalendarChecks, change: hasCarryover ? "rollover" : "clean" });
        setLoadingError("");
      } catch {
        if (!request.signal.aborted && !latest.current) setLoadingError("업무를 불러오지 못했어요.");
      } finally {
        pending = undefined;
      }
    }

    const refreshVisibleMemo = () => {
      if (!document.hidden) void refreshMemo();
    };
    void refreshMemo();
    window.addEventListener("focus", refreshVisibleMemo);
    window.addEventListener("online", refreshVisibleMemo);
    document.addEventListener("visibilitychange", refreshVisibleMemo);
    const interval = window.setInterval(refreshVisibleMemo, MEMO_SYNC_MS);
    return () => {
      pending?.abort();
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshVisibleMemo);
      window.removeEventListener("online", refreshVisibleMemo);
      document.removeEventListener("visibilitychange", refreshVisibleMemo);
    };
  }, [date, reloadCount, replaceEditor, taskTextDraft]);

  useEffect(() => {
    let pending: AbortController | undefined;

    function refreshCalendar() {
      pending?.abort();
      const request = new AbortController();
      pending = request;
      async function loadCalendar(day: string, setLoaded: typeof setCalendar) {
        try {
          const response = await fetch(`/api/calendar?date=${day}`, { cache: "no-store", signal: request.signal });
          const data = await response.json();
          if (!response.ok || !data?.ok || !Array.isArray(data.tasks)) throw new Error("일정 조회 실패");
          if (!request.signal.aborted) setLoaded({ date: day, tasks: data.tasks });
        } catch {
          if (request.signal.aborted) return;
          setLoaded(previous => ({ date: day, tasks: previous?.date === day ? previous.tasks : [], error: true }));
        }
      }

      void loadCalendar(date, setCalendar);
      void loadCalendar(tomorrowDate, setTomorrowCalendar);
    }

    refreshCalendar();
    window.addEventListener("olivia-calendar-updated", refreshCalendar);
    window.addEventListener("focus", refreshCalendar);
    return () => {
      pending?.abort();
      window.removeEventListener("olivia-calendar-updated", refreshCalendar);
      window.removeEventListener("focus", refreshCalendar);
    };
  }, [date, reloadCount, tomorrowDate]);

  const save = useCallback((force = false) => {
    const next = saveQueue.current.then(async () => {
      const snapshot = latest.current;
      if (!snapshot || (snapshot.change === "clean" && (!force || snapshot.memo.savedAt))) return true;
      writing.current = true;
      setSaving(true);
      setSaveError("");
      try {
        const body = JSON.stringify({ memo: snapshot.memo, initialize: snapshot.change !== "edited" });
        const { memo } = await requestMemo<{ memo: DailyWorkMemo }>("", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body,
          keepalive: new Blob([body]).size < 60 * 1024,
        });
        const active = latest.current;
        if (active === snapshot) {
          replaceEditor({ ...snapshot, memo, change: "clean" });
        } else if (active?.memo.date === snapshot.memo.date) {
          replaceEditor({ ...active, memo: { ...active.memo, savedAt: memo.savedAt } });
        }
        return true;
      } catch (error) {
        setSaveError(error instanceof Error ? error.message : "업무를 저장하지 못했어요.");
        return false;
      } finally {
        writing.current = false;
        setSaving(false);
      }
    });
    saveQueue.current = next;
    return next;
  }, [replaceEditor]);

  useEffect(() => {
    if (!editor || editor.change === "clean" || switching) return;
    const timer = window.setTimeout(() => { void save(); }, AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [editor, save, switching]);

  useEffect(() => {
    const flush = () => { void save(); };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [save]);

  function edit(update: (current: DailyWorkMemo) => DailyWorkMemo) {
    const active = latest.current;
    if (active && !navigating.current) {
      const memo = update(active.memo);
      if (memo !== active.memo) replaceEditor({ ...active, memo, change: "edited" });
    }
  }

  const openDate = useCallback(async (nextDate: string) => {
    if (navigating.current) return;
    if (nextDate === date) {
      setHistoryOpen(false);
      setReloadCount(count => count + 1);
      return;
    }
    navigating.current = true;
    setSwitching(true);
    try {
      if (!await save()) return;
      replaceEditor(null);
      setLoadingError("");
      setSaveError("");
      setHistoryOpen(false);
      setDate(nextDate);
    } finally {
      navigating.current = false;
      setSwitching(false);
    }
  }, [date, replaceEditor, save]);

  useEffect(() => {
    function checkDate() {
      const now = buildOliviaRuntimeContext().todayISO;
      if (now === today) return;
      setToday(now);
      if (date === today) void openDate(now);
    }
    const midnight = Date.parse(`${shiftDailyWorkDate(today, 1)}T00:00:00+09:00`);
    const timer = window.setTimeout(checkDate, Math.max(0, midnight - Date.now()) + 50);
    document.addEventListener("visibilitychange", checkDate);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", checkDate);
    };
  }, [date, openDate, today]);

  useEffect(() => {
    if (!historyOpen) return;
    const controller = new AbortController();
    requestMemo<{ dates: string[] }>("?history=1", { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setHistory(data);
    }).catch(() => {
      if (!controller.signal.aborted) setHistory({ error: "지난 메모를 불러오지 못했어요." });
    });
    return () => controller.abort();
  }, [historyOpen]);

  return {
    today, date, memo: editor?.memo, editing: editor?.change === "edited",
    calendar: calendar?.date === date ? calendar : null,
    tomorrowCalendar: tomorrowCalendar?.date === tomorrowDate ? tomorrowCalendar : null,
    previousCalendarChecks: editor?.previousCalendarChecks,
    saving, switching, loadingError, saveError, historyOpen, history, edit, openDate, save,
    reload() {
      setLoadingError("");
      setReloadCount(count => count + 1);
    },
    toggleHistory() {
      if (!historyOpen) setHistory(null);
      setHistoryOpen(!historyOpen);
    },
  };
}
