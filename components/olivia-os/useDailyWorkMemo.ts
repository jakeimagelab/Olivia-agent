"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { shiftDailyWorkDate, type DailyWorkCalendarTask, type DailyWorkMemo } from "@/lib/olivia/dailyWorkMemo";
import { buildOliviaRuntimeContext } from "@/lib/olivia/runtime/buildRuntimeContext";

const MEMO_API = "/api/olivia/daily-work-memo";
const AUTOSAVE_MS = 2000;

type Editor = { memo: DailyWorkMemo; change: "clean" | "rollover" | "edited" };
type MemoHistory = { dates: string[] } | { error: string };
type CalendarState = { date: string; tasks: DailyWorkCalendarTask[]; error?: boolean };

async function requestMemo<T>(query: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${MEMO_API}${query}`, { cache: "no-store", ...options });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || "하루 일과 요청을 처리하지 못했어요.");
  return data;
}

export function useDailyWorkMemo() {
  const [today, setToday] = useState(() => buildOliviaRuntimeContext().todayISO);
  const [date, setDate] = useState(today);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [calendar, setCalendar] = useState<CalendarState | null>(null);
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

  const replaceEditor = useCallback((next: Editor | null) => {
    latest.current = next;
    setEditor(next);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    requestMemo<{ memo: DailyWorkMemo }>(`?date=${date}`, { signal: controller.signal }).then(({ memo }) => {
      if (controller.signal.aborted) return;
      replaceEditor({ memo, change: !memo.savedAt && memo.todo.length > 0 ? "rollover" : "clean" });
    }).catch(() => {
      if (!controller.signal.aborted) setLoadingError("하루 일과를 불러오지 못했어요.");
    });
    return () => controller.abort();
  }, [date, reloadCount, replaceEditor]);

  useEffect(() => {
    let pending: AbortController | undefined;

    function refreshCalendar() {
      pending?.abort();
      const request = new AbortController();
      pending = request;
      void fetch(`/api/calendar?date=${date}`, { cache: "no-store", signal: request.signal })
        .then(async response => {
          const data = await response.json();
          if (!response.ok || !data?.ok || !Array.isArray(data.tasks)) throw new Error("일정 조회 실패");
          if (!request.signal.aborted) setCalendar({ date, tasks: data.tasks });
        }).catch(() => {
          if (request.signal.aborted) return;
          setCalendar(previous => ({ date, tasks: previous?.date === date ? previous.tasks : [], error: true }));
        });
    }

    refreshCalendar();
    window.addEventListener("olivia-calendar-updated", refreshCalendar);
    window.addEventListener("focus", refreshCalendar);
    return () => {
      pending?.abort();
      window.removeEventListener("olivia-calendar-updated", refreshCalendar);
      window.removeEventListener("focus", refreshCalendar);
    };
  }, [date, reloadCount]);

  const save = useCallback((force = false) => {
    const next = saveQueue.current.then(async () => {
      const snapshot = latest.current;
      if (!snapshot || (snapshot.change === "clean" && !force)) return true;
      setSaving(true);
      setSaveError("");
      try {
        const body = JSON.stringify({ memo: snapshot.memo, initialize: snapshot.change === "rollover" });
        const { memo } = await requestMemo<{ memo: DailyWorkMemo }>("", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body,
          keepalive: new Blob([body]).size < 60 * 1024,
        });
        const active = latest.current;
        if (active === snapshot) {
          replaceEditor({ memo, change: "clean" });
        } else if (active?.memo.date === snapshot.memo.date) {
          replaceEditor({ ...active, memo: { ...active.memo, savedAt: memo.savedAt } });
        }
        return true;
      } catch (error) {
        setSaveError(error instanceof Error ? error.message : "하루 일과를 저장하지 못했어요.");
        return false;
      } finally {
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
    if (latest.current && !navigating.current) {
      replaceEditor({ memo: update(latest.current.memo), change: "edited" });
    }
  }

  const openDate = useCallback(async (nextDate: string) => {
    if (navigating.current) return;
    if (nextDate === date) {
      setHistoryOpen(false);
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
