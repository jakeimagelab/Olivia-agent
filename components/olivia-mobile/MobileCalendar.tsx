"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bell, Check, ChevronLeft, ChevronRight, Clock3, MapPin, Pencil, Repeat2, Trash2 } from "lucide-react";
import type { CalendarTodo } from "@/lib/calendarTodos";
import { CALENDAR_REMINDER_LABEL, CALENDAR_REMINDER_MINUTES, type CalendarReminderMinutes } from "@/lib/calendarReminders";
import { scheduleRequestText } from "@/lib/olivia/desktop/homeSections";
import {
  getMobileCalendarMonthGrid,
  getMobileCalendarWeek,
  mobileCalendarDateKey,
  mobileCalendarTimeToMinutes,
  moveMobileCalendarDate,
  moveMobileCalendarMonth,
  parseMobileCalendarDate,
} from "@/lib/olivia/mobile/calendarLayout";
import { mobileRequest, reasonOf } from "@/lib/olivia/mobile/request";
import { MobileAskReply, useMobileAsk } from "./MobileAsk";
import { OverdueCard } from "./MobileConfirmSheet";
import { MobileInput, MobileInputDock } from "./MobileInput";
import { MobileUndoStrip } from "./MobileUndo";
import { useMobileConfirm } from "./useMobileConfirm";
import ui from "./MobileUi.module.css";
import styles from "./OliviaMobileShell.module.css";

type CalendarTask = {
  id: string;
  title: string;
  date: string;
  time?: string | null;
  end_time?: string | null;
  location?: string | null;
  memo?: string | null;
  category?: string | null;
  completed?: boolean;
  reminder_enabled?: boolean;
  reminder_minutes_before?: CalendarReminderMinutes;
};

type CalendarDraft = {
  id?: string;
  title: string;
  date: string;
  time: string;
  endTime: string;
  allDay: boolean;
  location: string;
  memo: string;
  reminderEnabled: boolean;
  reminderMinutes: CalendarReminderMinutes;
  category?: string | null;
};

const CATEGORY_COLORS: Record<string, string> = {
  shoot: "#c9822b",
  client: "#2f5a46",
  admin: "#8a7a3c",
  personal: "#7f8d84",
  general: "#4d7f95",
};

function formatHeading(value: string) {
  return new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", day: "numeric", weekday: "short" }).format(parseMobileCalendarDate(value));
}

function formatCompactDate(value: string) {
  return new Intl.DateTimeFormat("ko-KR", { month: "long", day: "numeric", weekday: "short" }).format(parseMobileCalendarDate(value));
}

function formatClock(value?: string | null) {
  if (!value) return "";
  const [hour = "0", minute = "00"] = value.split(":");
  const hourNumber = Number(hour);
  const period = hourNumber < 12 ? "오전" : "오후";
  return `${period} ${hourNumber % 12 || 12}:${minute}`;
}

function formatPickerDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return value;
  return `${year}. ${month}. ${day}.`;
}

function formatTimeRange(task: CalendarTask) {
  if (!task.time) return "종일";
  const start = formatClock(task.time);
  return task.end_time ? `${start} – ${formatClock(task.end_time)}` : start;
}

function emptyDraft(date: string): CalendarDraft {
  return { title: "", date, time: "09:00", endTime: "10:00", allDay: false, location: "", memo: "", reminderEnabled: false, reminderMinutes: 30 };
}

function draftForTask(task: CalendarTask): CalendarDraft {
  const time = task.time?.slice(0, 5) || "09:00";
  const endTime = task.end_time?.slice(0, 5) || (() => {
    const minutes = Math.min(23 * 60 + 59, (mobileCalendarTimeToMinutes(time) ?? 9 * 60) + 60);
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  })();
  return {
    id: task.id,
    title: task.title,
    date: task.date,
    time,
    endTime,
    allDay: !task.time,
    location: task.location || "",
    memo: task.memo || "",
    reminderEnabled: task.reminder_enabled === true,
    reminderMinutes: task.reminder_minutes_before ?? 30,
    category: task.category,
  };
}

function WeekStrip({ selectedDate, taskDates, onSelect, onMoveWeek }: {
  selectedDate: string;
  taskDates: Set<string>;
  onSelect: (date: string) => void;
  onMoveWeek: (direction: -1 | 1) => void;
}) {
  const gesture = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const week = useMemo(() => getMobileCalendarWeek(selectedDate), [selectedDate]);

  return (
    <div
      className={ui.week}
      data-mobile-swipe-lock
      onPointerDown={(event) => {
        if (event.pointerType !== "touch") return;
        gesture.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerUp={(event) => {
        const start = gesture.current;
        gesture.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        if (!start || start.pointerId !== event.pointerId) return;
        const deltaX = event.clientX - start.x;
        const deltaY = event.clientY - start.y;
        if (Math.abs(deltaX) >= 42 && Math.abs(deltaX) > Math.abs(deltaY) * 1.25) onMoveWeek(deltaX < 0 ? 1 : -1);
      }}
      onPointerCancel={() => { gesture.current = null; }}
    >
      {week.map((key) => {
        const selected = selectedDate === key;
        const today = mobileCalendarDateKey() === key;
        return (
          <button
            type="button"
            key={key}
            aria-pressed={selected}
            data-today={today || undefined}
            data-has={taskDates.has(key) || undefined}
            onClick={() => onSelect(key)}
            aria-label={`${formatCompactDate(key)}${taskDates.has(key) ? ", 일정 있음" : ""}`}
          >
            <span>{new Intl.DateTimeFormat("ko-KR", { weekday: "short" }).format(parseMobileCalendarDate(key))}</span>
            <strong>{parseMobileCalendarDate(key).getDate()}</strong>
            <i aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

function CalendarEventScreen({ task, draft, saving, deleting, error, onBack, onEdit, onDraft, onSave, onDelete }: {
  task: CalendarTask | null;
  draft: CalendarDraft | null;
  saving: boolean;
  deleting: boolean;
  error: string;
  onBack: () => void;
  onEdit: () => void;
  onDraft: (draft: CalendarDraft) => void;
  onSave: () => void;
  onDelete: () => void;
}) {
  const editing = draft !== null;
  const displayedDate = draft?.date || task?.date || mobileCalendarDateKey();

  if (editing && draft) {
    return (
      <section className={styles.calendarEventScreen} aria-label={draft.id ? "일정 편집" : "새 일정"}>
        <header className={styles.calendarEventHeader}>
          <button type="button" onClick={onBack}><ChevronLeft size={19} /><span>{draft.id ? "상세" : "캘린더"}</span></button>
          <h1>{draft.id ? "이벤트 편집" : "새 이벤트"}</h1><span />
        </header>
        <form className={styles.calendarEditForm} onSubmit={(event) => { event.preventDefault(); onSave(); }}>
          <div className={styles.calendarEditBody}>
            <label className={styles.calendarField}><span>제목</span><input autoFocus value={draft.title} onChange={(event) => onDraft({ ...draft, title: event.target.value })} placeholder="일정 제목" /></label>
            <div className={styles.calendarSettingRow}>
              <span>종일</span>
              <button type="button" role="switch" aria-checked={draft.allDay} className={draft.allDay ? styles.calendarSwitchOn : undefined} onClick={() => onDraft({ ...draft, allDay: !draft.allDay, reminderEnabled: draft.allDay ? draft.reminderEnabled : false })}><i /></button>
            </div>
            <div className={styles.calendarDateTimeGroup}>
              <div className={styles.calendarDateTimeRow}>
                <span className={styles.calendarDateTimeLabel}>시작</span>
                <span className={styles.calendarDateTimeInputs} data-all-day={draft.allDay}>
                  <label className={styles.calendarPickerField}>
                    <span aria-hidden="true">{formatPickerDate(draft.date)}</span>
                    <input aria-label="시작 날짜" type="date" value={draft.date} onChange={(event) => onDraft({ ...draft, date: event.target.value })} />
                  </label>
                  {draft.allDay ? null : (
                    <label className={styles.calendarPickerField}>
                      <span aria-hidden="true">{formatClock(draft.time)}</span>
                      <input aria-label="시작 시간" type="time" value={draft.time} onChange={(event) => onDraft({ ...draft, time: event.target.value })} />
                    </label>
                  )}
                </span>
              </div>
              <div className={styles.calendarDateTimeRow}>
                <span className={styles.calendarDateTimeLabel}>종료</span>
                <span className={styles.calendarDateTimeInputs} data-all-day={draft.allDay}>
                  <label className={styles.calendarPickerField}>
                    <span aria-hidden="true">{formatPickerDate(draft.date)}</span>
                    <input aria-label="종료 날짜" type="date" value={draft.date} onChange={(event) => onDraft({ ...draft, date: event.target.value })} />
                  </label>
                  {draft.allDay ? null : (
                    <label className={styles.calendarPickerField}>
                      <span aria-hidden="true">{formatClock(draft.endTime)}</span>
                      <input aria-label="종료 시간" type="time" value={draft.endTime} onChange={(event) => onDraft({ ...draft, endTime: event.target.value })} />
                    </label>
                  )}
                </span>
              </div>
            </div>
            <div className={styles.calendarSettingRow} aria-label="반복 설정"><span><Repeat2 size={16} /> 반복</span><strong>안 함</strong></div>
            <label className={styles.calendarField}><span>위치</span><input value={draft.location} onChange={(event) => onDraft({ ...draft, location: event.target.value })} placeholder="위치" /></label>
            <label className={styles.calendarField}>
              <span><Bell size={15} /> 알림</span>
              <select value={draft.reminderEnabled ? String(draft.reminderMinutes) : "none"} disabled={draft.allDay} onChange={(event) => onDraft({ ...draft, reminderEnabled: event.target.value !== "none", reminderMinutes: event.target.value === "none" ? 30 : Number(event.target.value) as CalendarReminderMinutes })}>
                <option value="none">없음</option>
                {CALENDAR_REMINDER_MINUTES.map((minutes) => <option value={minutes} key={minutes}>{CALENDAR_REMINDER_LABEL[minutes]}</option>)}
              </select>
              {draft.allDay ? <small>시작 시간이 있는 일정에서 알림을 설정할 수 있어요.</small> : null}
            </label>
            <label className={styles.calendarField}><span>메모</span><textarea rows={5} value={draft.memo} onChange={(event) => onDraft({ ...draft, memo: event.target.value })} placeholder="필요한 내용을 적어주세요." /></label>
            {error ? <p className={styles.calendarFormError}>{error}</p> : null}
          </div>
          <div className={styles.calendarSaveBar}><button type="submit" disabled={saving || !draft.title.trim()}>{saving ? "저장 중..." : "저장"}</button></div>
        </form>
      </section>
    );
  }

  if (!task) return null;
  return (
    <section className={styles.calendarEventScreen} aria-label="일정 상세">
      <header className={styles.calendarEventHeader}>
        <button type="button" onClick={onBack}><ChevronLeft size={19} /><span>{formatCompactDate(displayedDate)}</span></button>
        <h1>이벤트</h1>
        <button type="button" onClick={onEdit}><Pencil size={16} /><span>편집</span></button>
      </header>
      <div className={styles.calendarEventBody}>
        <section className={styles.calendarEventHero}><i style={{ background: CATEGORY_COLORS[task.category || "general"] || CATEGORY_COLORS.general }} /><div><h2>{task.title}</h2><p>{formatHeading(task.date)}</p></div></section>
        <div className={styles.calendarDetailList}>
          <div><Clock3 size={18} /><span><small>시간</small><strong>{formatTimeRange(task)}</strong></span></div>
          <div><MapPin size={18} /><span><small>위치</small><strong>{task.location || "위치 없음"}</strong></span></div>
          <div><Repeat2 size={18} /><span><small>반복</small><strong>안 함</strong></span></div>
          <div><Bell size={18} /><span><small>알림</small><strong>{task.reminder_enabled ? CALENDAR_REMINDER_LABEL[task.reminder_minutes_before ?? 30] : "없음"}</strong></span></div>
        </div>
        {task.memo ? <section className={styles.calendarEventMemo}><h3>메모</h3><p>{task.memo}</p></section> : null}
        {error ? <p className={styles.calendarFormError}>{error}</p> : null}
        <button type="button" className={styles.calendarDeleteEvent} disabled={deleting} onClick={onDelete}><Trash2 size={17} />{deleting ? "삭제 중..." : "이벤트 삭제"}</button>
      </div>
    </section>
  );
}

const UPCOMING_LIMIT = 6;
const OVERDUE_LIMIT = 2;

export default function MobileCalendar({ onOpenChat }: { onOpenChat: () => void }) {
  const today = mobileCalendarDateKey();
  const [monthOpen, setMonthOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState(mobileCalendarDateKey);
  const [tasks, setTasks] = useState<CalendarTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeTask, setActiveTask] = useState<CalendarTask | null>(null);
  const [draft, setDraft] = useState<CalendarDraft | null>(null);
  const [eventError, setEventError] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [allUpcoming, setAllUpcoming] = useState(false);
  const [allOverdue, setAllOverdue] = useState(false);
  const [text, setText] = useState("");
  const [todos, setTodos] = useState<CalendarTodo[]>([]);
  const [todosLoading, setTodosLoading] = useState(true);
  const [todoError, setTodoError] = useState("");
  const [todoTitle, setTodoTitle] = useState("");
  const [todoSaving, setTodoSaving] = useState(false);
  const [todoBusyId, setTodoBusyId] = useState<string | null>(null);
  const confirm = useMobileConfirm();

  // 주가 두 달에 걸치거나 다음 달 일정이 '다가오는 일정'에 들어올 수 있어 필요한 달을 함께 읽는다.
  const months = useMemo(() => {
    const week = getMobileCalendarWeek(selectedDate);
    return [...new Set([selectedDate, week[0], week[6], today, moveMobileCalendarMonth(today, 1)].map((date) => date.slice(0, 7)))].sort().join(",");
  }, [selectedDate, today]);
  const load = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const pages = await Promise.all(months.split(",").map((month) => mobileRequest<{ tasks?: CalendarTask[] }>(`/api/calendar?month=${month}`, {}, "일정을 불러오지 못했어요.")));
      const next = pages.flatMap((page) => page.tasks ?? []).sort((left, right) => `${left.date} ${left.time ?? ""}`.localeCompare(`${right.date} ${right.time ?? ""}`));
      setTasks(next);
      return next;
    } catch (loadError) { setError(reasonOf(loadError)); return null; }
    finally { setLoading(false); }
  }, [months]);

  const loadTodos = useCallback(async () => {
    setTodosLoading(true); setTodoError("");
    try {
      const response = await fetch("/api/calendar/todos", { cache: "no-store" });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) throw new Error(payload?.error || "할 일을 불러오지 못했어요.");
      setTodos(payload.todos || []);
    } catch (loadError) { setTodoError(loadError instanceof Error ? loadError.message : "할 일을 불러오지 못했어요."); }
    finally { setTodosLoading(false); }
  }, []);

  // 말로 등록한 일정이 있는 날로 옮겨, 등록된 결과를 이 화면에서 바로 보여준다.
  const knownIds = useRef<Set<string> | null>(null);
  const ask = useMobileAsk(() => {
    const known = knownIds.current;
    knownIds.current = null;
    void load().then((next) => {
      const added = known && next?.find(({ id }) => !known.has(id));
      if (added) setSelectedDate(added.date);
    });
    confirm.refresh();
  });

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void loadTodos(); }, [loadTodos]);
  useEffect(() => {
    const refresh = () => { void load(); void loadTodos(); };
    window.addEventListener("olivia-resource-updated", refresh);
    window.addEventListener("olivia-calendar-updated", refresh);
    return () => { window.removeEventListener("olivia-resource-updated", refresh); window.removeEventListener("olivia-calendar-updated", refresh); };
  }, [load, loadTodos]);

  const selectedTasks = useMemo(() => tasks.filter((task) => task.date === selectedDate), [selectedDate, tasks]);
  const upcoming = useMemo(() => tasks.filter((task) => task.date > today && task.date !== selectedDate && !task.completed), [selectedDate, tasks, today]);
  const monthGrid = useMemo(() => getMobileCalendarMonthGrid(selectedDate), [selectedDate]);
  const taskDates = useMemo(() => new Set(tasks.map((task) => task.date)), [tasks]);
  const sortedTodos = useMemo(() => [...todos].sort((left, right) => Number(left.completed) - Number(right.completed) || left.sortOrder - right.sortOrder || left.createdAt.localeCompare(right.createdAt)), [todos]);

  const openTask = (task: CalendarTask) => { setEventError(""); setDraft(null); setActiveTask(task); };
  const toggleTask = async (task: CalendarTask) => {
    const completed = !task.completed;
    const mark = (value: boolean) => setTasks((current) => current.map((item) => item.id === task.id ? { ...item, completed: value } : item));
    setCheckingId(task.id); setError(""); mark(completed);
    try {
      await mobileRequest("/api/calendar/complete", { method: "POST", body: { id: task.id, completed } });
      window.dispatchEvent(new CustomEvent("olivia-calendar-updated"));
      confirm.refresh();
    } catch (saveError) { mark(!completed); setError(reasonOf(saveError)); }
    finally { setCheckingId(null); }
  };
  const register = (value: string) => {
    knownIds.current = new Set(tasks.map(({ id }) => id));
    setText("");
    ask.send(scheduleRequestText(value));
  };

  const save = async () => {
    if (!draft?.title.trim() || !draft.date || saving) return;
    const startMinutes = mobileCalendarTimeToMinutes(draft.time);
    const endMinutes = mobileCalendarTimeToMinutes(draft.endTime);
    if (!draft.allDay && startMinutes != null && endMinutes != null && endMinutes <= startMinutes) { setEventError("종료 시간은 시작 시간보다 뒤여야 합니다."); return; }
    setSaving(true); setEventError("");
    try {
      const response = await fetch("/api/calendar", {
        method: draft.id ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(draft.id ? { id: draft.id } : {}), title: draft.title.trim(), date: draft.date,
          time: draft.allDay ? null : draft.time || null, end_time: draft.allDay ? null : draft.endTime || null,
          location: draft.location.trim() || null, memo: draft.memo.trim(),
          reminder_enabled: draft.allDay ? false : draft.reminderEnabled, reminder_minutes_before: draft.reminderMinutes,
        }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) throw new Error(payload?.error || "일정을 저장하지 못했어요.");
      const savedTask: CalendarTask = {
        id: draft.id || payload.id, title: draft.title.trim(), date: draft.date,
        time: draft.allDay ? null : draft.time, end_time: draft.allDay ? null : draft.endTime,
        location: draft.location.trim() || null, memo: draft.memo.trim(), category: draft.category || activeTask?.category || "general",
        reminder_enabled: !draft.allDay && draft.reminderEnabled, reminder_minutes_before: draft.reminderMinutes,
      };
      setSelectedDate(draft.date); setActiveTask(savedTask); setDraft(null);
      window.dispatchEvent(new CustomEvent("olivia-calendar-updated"));
      await load();
    } catch (saveError) { setEventError(saveError instanceof Error ? saveError.message : "일정을 저장하지 못했어요."); }
    finally { setSaving(false); }
  };

  const deleteEvent = async () => {
    if (!activeTask || deleting || !window.confirm("이 일정을 삭제할까요?")) return;
    setDeleting(true); setEventError("");
    try {
      const response = await fetch(`/api/calendar?id=${encodeURIComponent(activeTask.id)}`, { method: "DELETE" });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) throw new Error(payload?.error || "일정을 삭제하지 못했어요.");
      setActiveTask(null); setDraft(null); window.dispatchEvent(new CustomEvent("olivia-calendar-updated")); await load();
    } catch (deleteError) { setEventError(deleteError instanceof Error ? deleteError.message : "일정을 삭제하지 못했어요."); }
    finally { setDeleting(false); }
  };

  const addTodo = async () => {
    const title = todoTitle.trim(); if (!title || todoSaving) return;
    setTodoSaving(true); setTodoError("");
    try {
      const response = await fetch("/api/calendar/todos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title }) });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) throw new Error(payload?.error || "할 일을 추가하지 못했어요.");
      setTodos((current) => [...current, payload.todo as CalendarTodo]); setTodoTitle(""); window.dispatchEvent(new CustomEvent("olivia-calendar-updated"));
    } catch (saveError) { setTodoError(saveError instanceof Error ? saveError.message : "할 일을 추가하지 못했어요."); }
    finally { setTodoSaving(false); }
  };

  const toggleTodo = async (todo: CalendarTodo) => {
    if (todoBusyId) return;
    const completed = !todo.completed; setTodoBusyId(todo.id); setTodoError("");
    setTodos((current) => current.map((item) => item.id === todo.id ? { ...item, completed } : item));
    try {
      const response = await fetch("/api/calendar/todos", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: todo.id, completed }) });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) throw new Error(payload?.error || "완료 상태를 바꾸지 못했어요.");
      setTodos((current) => current.map((item) => item.id === todo.id ? payload.todo as CalendarTodo : item)); window.dispatchEvent(new CustomEvent("olivia-calendar-updated"));
    } catch (saveError) { setTodos((current) => current.map((item) => item.id === todo.id ? todo : item)); setTodoError(saveError instanceof Error ? saveError.message : "완료 상태를 바꾸지 못했어요."); }
    finally { setTodoBusyId(null); }
  };

  const deleteTodo = async (todo: CalendarTodo) => {
    if (todoBusyId) return;
    setTodoBusyId(todo.id); setTodoError(""); setTodos((current) => current.filter((item) => item.id !== todo.id));
    try {
      const response = await fetch(`/api/calendar/todos?id=${encodeURIComponent(todo.id)}`, { method: "DELETE" });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) throw new Error(payload?.error || "할 일을 삭제하지 못했어요.");
      window.dispatchEvent(new CustomEvent("olivia-calendar-updated"));
    } catch (saveError) { setTodos((current) => current.some((item) => item.id === todo.id) ? current : [...current, todo]); setTodoError(saveError instanceof Error ? saveError.message : "할 일을 삭제하지 못했어요."); }
    finally { setTodoBusyId(null); }
  };

  if (activeTask || draft) {
    return <CalendarEventScreen task={activeTask} draft={draft} saving={saving} deleting={deleting} error={eventError}
      onBack={() => { setEventError(""); if (draft && activeTask) setDraft(null); else { setDraft(null); setActiveTask(null); } }}
      onEdit={() => { if (activeTask) setDraft(draftForTask(activeTask)); }} onDraft={setDraft}
      onSave={() => void save()} onDelete={() => void deleteEvent()} />;
  }

  const overdue = allOverdue ? confirm.overdue : confirm.overdue.slice(0, OVERDUE_LIMIT);
  const month = parseMobileCalendarDate(selectedDate);
  return (
    <section className={ui.page} data-dock="tall" aria-label="일정">
      <header className={ui.top}>
        <h1>일정<small>{month.getFullYear()}년 {month.getMonth() + 1}월</small></h1>
        <button type="button" className={ui.button} disabled={selectedDate === today} onClick={() => setSelectedDate(today)}>오늘</button>
        <button type="button" className={ui.button} aria-expanded={monthOpen} onClick={() => setMonthOpen(!monthOpen)}>{monthOpen ? "주 보기" : "월 보기"}</button>
      </header>

      {monthOpen ? <div className={ui.month} data-mobile-swipe-lock>
        <div className={ui.monthMove}>
          <button type="button" aria-label="이전 달" onClick={() => setSelectedDate(moveMobileCalendarMonth(selectedDate, -1))}><ChevronLeft size={21} /></button>
          <strong>{month.getMonth() + 1}월</strong>
          <button type="button" aria-label="다음 달" onClick={() => setSelectedDate(moveMobileCalendarMonth(selectedDate, 1))}><ChevronRight size={21} /></button>
        </div>
        {Array.from("일월화수목금토").map((day) => <span key={day}>{day}</span>)}
        {monthGrid.map(({ key, inMonth }) => <button type="button" key={key} data-outside={!inMonth || undefined} data-today={key === today || undefined} data-has={taskDates.has(key) || undefined}
          aria-pressed={selectedDate === key} aria-label={`${formatCompactDate(key)}${taskDates.has(key) ? ", 일정 있음" : ""}`} onClick={() => setSelectedDate(key)}>{parseMobileCalendarDate(key).getDate()}<i aria-hidden="true" /></button>)}
      </div> : <WeekStrip selectedDate={selectedDate} taskDates={taskDates} onSelect={setSelectedDate} onMoveWeek={(direction) => setSelectedDate((current) => moveMobileCalendarDate(current, direction * 7))} />}

      <MobileAskReply ask={ask} onOpenChat={onOpenChat} />

      {confirm.overdue.length ? <section className={ui.section}>
        <h2>지난 일정 확인<b>{confirm.overdue.length}</b></h2>
        {overdue.map((task) => <OverdueCard key={task.id} task={task} confirm={confirm} />)}
        {confirm.overdue.length > overdue.length ? <button type="button" className={ui.button} onClick={() => setAllOverdue(true)}>{confirm.overdue.length - overdue.length}건 더 보기</button> : null}
      </section> : null}

      <section className={ui.section}>
        <h2>{selectedDate === today ? "오늘" : formatCompactDate(selectedDate)}<b>{selectedTasks.length || ""}</b></h2>
        {error ? <div className={ui.card} data-tone="fail"><p className={ui.error} role="alert">{error}</p><button type="button" className={ui.button} onClick={() => void load()}>다시 불러오기</button></div> : null}
        {selectedTasks.length ? <div className={ui.rows}>{selectedTasks.map((task) => <div key={task.id} className={ui.row} data-done={task.completed || undefined}>
          <button type="button" className={ui.rowCheck} aria-pressed={Boolean(task.completed)} disabled={checkingId === task.id} aria-label={`${task.title} ${task.completed ? "끝남 취소" : "끝남"}`} onClick={() => void toggleTask(task)}><span className={ui.checkBox}>{task.completed ? <Check size={16} strokeWidth={3} /> : null}</span></button>
          <button type="button" className={ui.rowOpen} onClick={() => openTask(task)}><span className={ui.rowText}>{task.title}{task.location ? <small>{task.location}</small> : null}</span><time>{task.time?.slice(0, 5) || "종일"}</time><ChevronRight size={18} /></button>
        </div>)}</div> : error ? null : <p className={ui.hint}>{loading ? "일정을 불러오는 중이에요" : selectedDate === today ? "오늘 예정된 일정이 없어요" : "이날 예정된 일정이 없어요"}</p>}
      </section>

      {upcoming.length ? <section className={ui.section}>
        <h2>다가오는 일정<b>{upcoming.length}</b></h2>
        <div className={ui.rows}>{(allUpcoming ? upcoming : upcoming.slice(0, UPCOMING_LIMIT)).map((task) => <button type="button" key={task.id} className={ui.row} onClick={() => openTask(task)}>
          <span className={ui.rowText}>{task.title}<small>{[formatCompactDate(task.date), task.location].filter(Boolean).join(" · ")}</small></span><time>{task.time?.slice(0, 5) || "종일"}</time><ChevronRight size={18} />
        </button>)}</div>
        {!allUpcoming && upcoming.length > UPCOMING_LIMIT ? <button type="button" className={ui.button} onClick={() => setAllUpcoming(true)}>{upcoming.length - UPCOMING_LIMIT}건 더 보기</button> : null}
      </section> : null}

      <details className={ui.fold}>
        <summary>할 일<b>{todos.filter(({ completed }) => !completed).length || ""}</b><ChevronRight size={18} aria-hidden="true" /></summary>
        <form className={ui.addRow} onSubmit={(event) => { event.preventDefault(); void addTodo(); }}>
          <input value={todoTitle} onChange={(event) => setTodoTitle(event.target.value)} placeholder="새 할 일" maxLength={160} aria-label="새 할 일" />
          <button type="submit" className={ui.button} disabled={todoSaving || !todoTitle.trim()}>추가</button>
        </form>
        {todoError ? <p className={ui.error} role="alert">{todoError} <button type="button" className={ui.button} onClick={() => void loadTodos()}>다시 불러오기</button></p> : null}
        {todosLoading ? <p className={ui.hint}>할 일을 불러오는 중이에요</p> : sortedTodos.length ? <div className={ui.rows}>{sortedTodos.map((todo) => <div key={todo.id} className={ui.row} data-done={todo.completed || undefined}>
          <button type="button" className={ui.rowCheck} disabled={todoBusyId === todo.id} onClick={() => void toggleTodo(todo)} aria-label={`${todo.title} ${todo.completed ? "미완료로 변경" : "완료"}`} aria-pressed={todo.completed}><span className={ui.checkBox}>{todo.completed ? <Check size={16} strokeWidth={3} /> : null}</span></button>
          <span className={ui.rowText}>{todo.title}</span>
          <button type="button" className={ui.rowCheck} disabled={todoBusyId === todo.id} onClick={() => void deleteTodo(todo)} aria-label={`${todo.title} 삭제`}><Trash2 size={18} /></button>
        </div>)}</div> : <p className={ui.hint}>등록된 할 일이 없어요</p>}
      </details>

      <MobileUndoStrip dock />
      <MobileInputDock>
        <div className={ui.chips}><button type="button" className={ui.chip} onClick={() => { setEventError(""); setDraft(emptyDraft(selectedDate)); }}>직접 입력해서 추가</button></div>
        <MobileInput value={text} onChange={setText} onSubmit={register} busy={ask.busy} label="일정 등록" placeholder="월요일 3시 서울온안과 촬영" />
      </MobileInputDock>
    </section>
  );
}
