"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Trash2 } from "lucide-react";
import { DAILY_WORK_NOTES_LENGTH, formatDailyWorkDate, shiftDailyWorkDate } from "@/lib/olivia/dailyWorkMemo";
import { MobileInput, MobileInputDock } from "./MobileInput";
import { addWork, todayWorkRows, tomorrowWorkRows, useMobileWork, type WorkRow } from "./MobileWorkProvider";
import ui from "./MobileUi.module.css";

type WorkTab = "today" | "tomorrow" | "notes";

export function MobileTabs<T extends string>({ tabs, value, onChange, label }: { tabs: ReadonlyArray<{ id: T; label: string }>; value: T; onChange: (value: T) => void; label: string }) {
  return <div className={ui.tabs} role="tablist" aria-label={label}>
    {tabs.map((tab) => <button type="button" role="tab" key={tab.id} aria-selected={tab.id === value} onClick={() => onChange(tab.id)}>{tab.label}</button>)}
  </div>;
}

/** 줄 전체를 눌러 체크하는 업무 목록. 업무 화면과 확인 시트가 함께 쓴다. */
export function MobileWorkRows({ rows, empty }: { rows: WorkRow[]; empty: string }) {
  const { edit, switching } = useMobileWork();
  if (!rows.length) return <p className={ui.empty}>{empty}</p>;
  return <div className={ui.rows}>
    {rows.map((row) => (
      <button type="button" key={row.key} className={ui.row} aria-pressed={row.done} disabled={switching} onClick={() => edit(row.toggle)}>
        <span className={ui.checkBox} aria-hidden="true">{row.done ? <Check size={16} strokeWidth={3} /> : null}</span>
        <span className={ui.rowText}>{row.text}</span>
        {row.time || row.carriedOver ? <span className={ui.rowEnd}>{row.time ?? "이월"}</span> : null}
      </button>
    ))}
  </div>;
}

/** 저장이 안 됐거나 불러오지 못했을 때만 말한다. */
export function MobileWorkProblem() {
  const { loadingError, saveError, memo, reload, save } = useMobileWork();
  if (loadingError && !memo) return <div className={ui.card} data-tone="fail"><p className={ui.error} role="alert">{loadingError}</p><button type="button" className={ui.button} onClick={reload}>다시 불러오기</button></div>;
  if (!memo) return <p className={ui.empty} role="status">업무를 불러오는 중이에요</p>;
  if (saveError) return <div className={ui.card} data-tone="fail"><p className={ui.error} role="alert">{saveError}</p><button type="button" className={ui.button} onClick={() => void save()}>다시 저장</button></div>;
  return null;
}

export default function MobileWork() {
  const { today, date, memo, calendar, tomorrowCalendar, previousCalendarChecks, switching, edit, openDate, taskTextDraft } = useMobileWork();
  const [tab, setTab] = useState<WorkTab>("today");
  const [text, setText] = useState("");
  const [deleted, setDeleted] = useState<{ list: "todayTasks" | "done" | "todo"; item: { id: string; text: string } } | null>(null);
  const latest = useRef({ date, today, openDate });
  latest.current = { date, today, openDate };
  // 다른 화면의 숫자는 늘 오늘 기준이므로, 지난 날짜를 보다가 나가면 오늘로 돌려놓는다.
  useEffect(() => () => {
    const { date: opened, today: now, openDate: open } = latest.current;
    if (opened !== now) void open(now);
  }, []);
  useEffect(() => {
    if (!deleted) return;
    const timer = window.setTimeout(() => setDeleted(null), 6_000);
    return () => window.clearTimeout(timer);
  }, [deleted]);

  const rows = memo ? todayWorkRows(memo, calendar?.tasks, previousCalendarChecks) : [];
  const next = memo ? tomorrowWorkRows(memo, tomorrowCalendar?.tasks) : [];
  const open = rows.filter(({ done }) => !done);
  const done = rows.filter((row) => row.done);
  const [managing, setManaging] = useState(false);
  const isToday = date === today;
  const lists = tab === "today" ? (["todayTasks", "done"] as const) : (["todo"] as const);

  const remove = (list: "todayTasks" | "done" | "todo", item: { id: string; text: string }) => {
    edit((current) => ({ ...current, [list]: current[list].filter(({ id }) => id !== item.id) }));
    setDeleted({ list, item });
  };

  return <section className={ui.page} aria-label="업무">
    <header className={ui.top}>
      <h1>업무<small>{formatDailyWorkDate(date)}</small></h1>
      <button type="button" className={ui.button} disabled={switching} onClick={() => void openDate(shiftDailyWorkDate(date, -1))}><ChevronLeft size={16} aria-hidden="true" />{isToday ? "어제" : "전날"}</button>
      {isToday
        ? <button type="button" className={ui.button} onClick={() => setTab("tomorrow")}>내일<ChevronRight size={16} aria-hidden="true" /></button>
        : <button type="button" className={ui.button} disabled={switching} onClick={() => void openDate(shiftDailyWorkDate(date, 1))}>{shiftDailyWorkDate(date, 1) === today ? "오늘" : "다음날"}<ChevronRight size={16} aria-hidden="true" /></button>}
    </header>
    <MobileTabs label="업무 나누기" value={tab} onChange={(value) => { setTab(value); setManaging(false); }} tabs={[
      { id: "today", label: `${isToday ? "오늘" : "이날"} 할 일 ${memo ? open.length : "…"}` },
      { id: "tomorrow", label: `${isToday ? "내일" : "다음날"} ${memo ? next.filter((row) => !row.done).length : "…"}` },
      { id: "notes", label: "메모" },
    ]} />
    <MobileWorkProblem />
    {memo && tab !== "notes" ? <>
      {managing ? <div className={ui.rows}>
        {lists.flatMap((list) => memo[list].map((item) => <div key={item.id} className={ui.row}>
          <input className={ui.rowText} style={{ border: 0, padding: 0, background: "none", font: "inherit", fontSize: 16, minHeight: 44 }} defaultValue={item.text} aria-label={`${item.text} 고치기`} maxLength={500}
            onChange={(event) => { taskTextDraft.current = event.currentTarget.value !== item.text; }}
            onBlur={(event) => {
              taskTextDraft.current = false;
              const value = event.currentTarget.value.trim();
              if (!value) { event.currentTarget.value = item.text; return; }
              if (value !== item.text) edit((current) => ({ ...current, [list]: current[list].map((row) => row.id === item.id ? { ...row, text: value } : row) }));
            }} />
          <button type="button" className={ui.iconButton} aria-label={`${item.text} 삭제`} onClick={() => remove(list, item)}><Trash2 size={18} /></button>
        </div>))}
        {lists.every((list) => !memo[list].length) ? <p className={ui.empty}>고칠 할 일이 없어요</p> : null}
      </div> : <MobileWorkRows rows={tab === "today" ? rows : next} empty={tab === "today" ? "할 일이 없어요. 아래에서 추가해 보세요." : "내일 할 일이 없어요"} />}
      {(tab === "today" ? calendar : tomorrowCalendar)?.error ? <p className={ui.error} role="status">캘린더 일정을 불러오지 못했어요.</p> : null}
      {tab === "today" && done.length ? <p className={ui.hint}><strong style={{ fontWeight: 600 }}>오늘 한 일 {done.length}</strong> · {done[0].text}{done.length > 1 ? ` 외 ${done.length - 1}건` : ""}</p> : null}
      <p className={ui.hint}>못 끝낸 일은 내일로 자동으로 넘어가요</p>
      <button type="button" className={ui.button} style={{ alignSelf: "flex-start" }} aria-pressed={managing} onClick={() => setManaging(!managing)}>{managing ? "고치기 끝" : "고치기 · 삭제"}</button>
    </> : null}
    {memo && tab === "notes" ? <textarea className={ui.notes} aria-label="메모" placeholder="연락, 장비, 기타 메모" maxLength={DAILY_WORK_NOTES_LENGTH} value={memo.notes}
      onChange={(event) => { const notes = event.currentTarget.value; edit((current) => ({ ...current, notes })); }} /> : null}
    {deleted ? <div className={`${ui.undo} ${ui.undoDock}`} role="status"><span>{deleted.item.text} — 삭제했어요</span><button type="button" onClick={() => {
      const { list, item } = deleted;
      edit((current) => ({ ...current, [list]: [...current[list], item] }));
      setDeleted(null);
    }}>되돌리기</button></div> : null}
    {memo ? <MobileInputDock>
      <MobileInput value={text} onChange={setText} label={tab === "tomorrow" ? "내일 할 일 추가" : tab === "notes" ? "메모에 추가" : "할 일 추가"}
        placeholder={tab === "tomorrow" ? "내일 할 일 추가" : tab === "notes" ? "메모에 한 줄 추가" : "할 일 추가"}
        onSubmit={(value) => {
          if (tab === "notes") edit((current) => ({ ...current, notes: [current.notes.trimEnd(), value].filter(Boolean).join("\n").slice(0, DAILY_WORK_NOTES_LENGTH) }));
          else edit((current) => addWork(current, tab === "tomorrow" ? "todo" : "todayTasks", value));
          setText("");
        }} />
    </MobileInputDock> : null}
  </section>;
}
