"use client";

import { useId, type KeyboardEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  DAILY_WORK_ITEM_LENGTH,
  DAILY_WORK_NOTES_LENGTH,
  formatDailyWorkDate,
  shiftDailyWorkDate,
} from "@/lib/olivia/dailyWorkMemo";
import { buildOliviaRuntimeContext } from "@/lib/olivia/runtime/buildRuntimeContext";
import desktopStyles from "./OliviaDesktop.module.css";
import styles from "./DailyWorkMemoCard.module.css";
import { useDailyWorkMemo } from "./useDailyWorkMemo";

function isComposing(event: KeyboardEvent) {
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}

function AddWorkLine({ label, onAdd }: { label: string; onAdd: (text: string) => void }) {
  return (
    <form
      className={styles.addLine}
      onKeyDown={event => {
        if (event.key === "Enter" && isComposing(event)) event.preventDefault();
      }}
      onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const text = String(new FormData(form).get("item") ?? "").trim();
        if (!text) return;
        onAdd(text);
        form.reset();
      }}
    >
      <button type="submit" aria-label={label}><Plus size={15} /></button>
      <input type="text" name="item" maxLength={DAILY_WORK_ITEM_LENGTH} placeholder={`${label}…`} aria-label={label} />
    </form>
  );
}

function workItem(text: string) {
  return { id: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`, text };
}

export function DailyWorkMemoCard() {
  const {
    today, date, memo, editing, saving, switching, loadingError, saveError,
    historyOpen, history, edit, openDate, save, reload, toggleHistory,
  } = useDailyWorkMemo();
  const id = useId();
  const savedAt = memo?.savedAt ? buildOliviaRuntimeContext(new Date(memo.savedAt)).localTime : "—";

  return (
    <section className={styles.card} aria-labelledby={`${id}-title`}>
      <header className={styles.header}>
        <div className={styles.title}>
          <h2 id={`${id}-title`}>하루 일과</h2>
          <time dateTime={date}>{formatDailyWorkDate(date)}</time>
        </div>
        <div className={styles.controls}>
          <div className={styles.dayButtons} role="group" aria-label="메모 날짜 이동">
            <button type="button" disabled={switching} onClick={() => void openDate(shiftDailyWorkDate(date, -1))}>
              <span aria-hidden="true">◀</span> 어제
            </button>
            <button type="button" aria-pressed={date === today} disabled={switching} onClick={() => void openDate(today)}>오늘</button>
            <button type="button" disabled={date >= today || switching} onClick={() => void openDate(shiftDailyWorkDate(date, 1))}>
              내일 <span aria-hidden="true">▶</span>
            </button>
          </div>
          <button type="button" aria-expanded={historyOpen} aria-controls={`${id}-history`} onClick={toggleHistory}>지난 메모</button>
        </div>
      </header>

      <div id={`${id}-history`} className={styles.history} hidden={!historyOpen}>
        {!history ? <p role="status">지난 메모를 불러오는 중이에요.</p> : null}
        {history && "error" in history ? <p role="alert">{history.error}</p> : null}
        {history && "dates" in history ? (
          history.dates.length ? (
            <ul aria-label="저장한 메모 날짜">
              {history.dates.map(day => (
                <li key={day}>
                  <button type="button" disabled={switching} aria-current={day === date ? "date" : undefined} onClick={() => void openDate(day)}>
                    <time dateTime={day}>{formatDailyWorkDate(day, true)}</time>
                  </button>
                </li>
              ))}
            </ul>
          ) : <p>지난 메모가 없습니다.</p>
        ) : null}
      </div>

      {memo ? (
        <fieldset className={styles.columns} disabled={switching}>
          <section className={styles.column} aria-labelledby={`${id}-done`}>
            <h3 id={`${id}-done`}>오늘 한 일 <span className={styles.count}>{memo.done.length}</span></h3>
            <p className={styles.help}>끝낸 작업을 한 줄씩 기록</p>
            <ul className={styles.items}>
              {memo.done.map((item, index) => (
                <li key={item.id} className={styles.line}>
                  <span className={styles.bullet} aria-hidden="true" />
                  <input
                    className={styles.editLine}
                    type="text"
                    aria-label={`한 일 ${index + 1} 수정`}
                    defaultValue={item.text}
                    maxLength={DAILY_WORK_ITEM_LENGTH}
                    onBlur={event => {
                      const input = event.currentTarget;
                      const text = input.value.trim() || item.text;
                      input.value = text;
                      if (text !== item.text) edit(current => ({
                        ...current, done: current.done.map(row => row.id === item.id ? { ...row, text } : row),
                      }));
                    }}
                    onKeyDown={event => {
                      if ((event.key !== "Enter" && event.key !== "Escape") || isComposing(event)) return;
                      event.preventDefault();
                      event.stopPropagation();
                      if (event.key === "Escape") event.currentTarget.value = item.text;
                      event.currentTarget.blur();
                    }}
                  />
                  <button type="button" className={styles.deleteLine} aria-label={`${item.text} 삭제`} onClick={() => edit(current => ({
                    ...current, done: current.done.filter(row => row.id !== item.id),
                  }))}><Trash2 size={14} /></button>
                </li>
              ))}
            </ul>
            <AddWorkLine label="한 일 추가" onAdd={text => edit(current => ({ ...current, done: [...current.done, workItem(text)] }))} />
          </section>

          <section className={styles.column} aria-labelledby={`${id}-todo`}>
            <h3 id={`${id}-todo`}>내일 할 일 <span className={styles.count}>{memo.todo.length}</span></h3>
            <p className={styles.help}>못 끝낸 항목은 다음 날로 자동 이월</p>
            <ul className={styles.items}>
              {memo.todo.map(item => (
                <li key={item.id} className={styles.line}>
                  <label className={styles.todo}>
                    <input type="checkbox" checked={item.completed} onChange={event => {
                      const completed = event.currentTarget.checked;
                      edit(current => ({
                        ...current, todo: current.todo.map(row => row.id === item.id ? { ...row, completed } : row),
                      }));
                    }} />
                    <span>{item.text}</span>
                  </label>
                  {item.carriedOver ? <span className={styles.rollover}>어제에서 이월</span> : null}
                </li>
              ))}
            </ul>
            <AddWorkLine label="할 일 추가" onAdd={text => edit(current => ({
              ...current, todo: [...current.todo, { ...workItem(text), completed: false, carriedOver: false }],
            }))} />
          </section>

          <section className={styles.column} aria-labelledby={`${id}-notes`}>
            <h3 id={`${id}-notes`}>메모 · 이슈</h3>
            <p className={styles.help} id={`${id}-notes-help`}>연락, 장비, 기타 자유 메모</p>
            <textarea
              className={styles.notes}
              aria-labelledby={`${id}-notes`}
              aria-describedby={`${id}-notes-help`}
              maxLength={DAILY_WORK_NOTES_LENGTH}
              value={memo.notes}
              onChange={event => {
                const notes = event.currentTarget.value;
                edit(current => ({ ...current, notes }));
              }}
            />
          </section>
        </fieldset>
      ) : (
        <div className={styles.message}>
          {loadingError ? (
            <><span role="alert">{loadingError}</span><button type="button" onClick={reload}>다시 불러오기</button></>
          ) : <span role="status">하루 일과를 불러오는 중이에요.</span>}
        </div>
      )}

      <footer className={styles.footer}>
        <div>
          <p>
            <span role="status">{saving ? "저장 중…" : `마지막 저장 ${savedAt}`}</span>
            {" · Olivia가 이 메모를 읽고 \"어제 뭐 했지?\"에 답합니다"}
          </p>
          {editing && !saving && !saveError ? <p className={styles.pending}>저장 대기 중</p> : null}
          {saveError ? <p role="alert" className={styles.error}>{saveError}</p> : null}
        </div>
        <button className={`${desktopStyles.homePrimaryAction} ${styles.save}`} type="button" disabled={!memo || saving || switching} onClick={() => void save(true)}>저장</button>
      </footer>
    </section>
  );
}
