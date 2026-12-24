"use client";

import {
  DndContext, DragOverlay, PointerSensor, pointerWithin, useDndContext,
  useDraggable, useDroppable, useSensor, useSensors, type DndContextProps, type DragEndEvent,
} from "@dnd-kit/core";
import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { GripVertical, Plus, Trash2 } from "lucide-react";
import {
  DAILY_WORK_ITEM_LENGTH,
  DAILY_WORK_NOTES_LENGTH,
  dailyWorkCalendarTime,
  formatDailyWorkDate,
  isDailyWorkCalendarTaskDone,
  moveDailyWorkTask,
  shiftDailyWorkDate,
  type DailyWorkCalendarTask,
  type DailyWorkItem,
  type DailyWorkTaskList,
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

type WorkDay = "today" | "tomorrow";
type WorkDragTask = { id: string; text: string; list: DailyWorkTaskList; date: string };

function otherWorkDay(list: DailyWorkTaskList): WorkDay {
  return list === "todo" ? "today" : "tomorrow";
}

function WorkTaskRow({ item, list, date, completed, onMove, children }: {
  item: DailyWorkItem;
  list: DailyWorkTaskList;
  date: string;
  completed: boolean;
  onMove: () => void;
  children: ReactNode;
}) {
  const workTask: WorkDragTask = { id: item.id, text: item.text, list, date };
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({
    id: `${list}:${item.id}`,
    data: { workTask },
  });
  const destination = otherWorkDay(list) === "today" ? "오늘" : "내일";

  return (
    <li ref={setNodeRef} className={styles.line} data-completed={completed} data-dragging={isDragging || undefined}>
      <button
        {...attributes}
        {...listeners}
        ref={setActivatorNodeRef}
        className={styles.dragHandle}
        type="button"
        aria-label={`${item.text} ${destination}로 이동`}
        aria-roledescription="업무 이동 손잡이"
        title={`끌어서 이동하거나 눌러서 ${destination}로 옮기기`}
        onClick={onMove}
      ><GripVertical size={14} aria-hidden="true" /></button>
      {children}
    </li>
  );
}

function WorkDayColumn({ day, headingId, children }: { day: WorkDay; headingId: string; children: ReactNode }) {
  const { setNodeRef, active, isOver } = useDroppable({ id: day });
  const task = active?.data.current?.workTask as WorkDragTask | undefined;
  const isTarget = task && otherWorkDay(task.list) === day;
  return (
    <section ref={setNodeRef} className={styles.column} aria-labelledby={headingId}
      data-drop-target={isTarget || undefined} data-drop-active={(isTarget && isOver) || undefined}>
      {children}
    </section>
  );
}

function WorkTaskDragPreview() {
  const { active } = useDndContext();
  const task = active?.data.current?.workTask as WorkDragTask | undefined;
  if (!task) return null;
  return createPortal(
    <DragOverlay dropAnimation={null} className={styles.dragOverlay}>
      <div className={styles.dragPreview} aria-hidden="true"><GripVertical size={14} /><span>{task.text}</span></div>
    </DragOverlay>,
    document.body,
  );
}

const workDragAccessibility: DndContextProps["accessibility"] = {
  screenReaderInstructions: { draggable: "업무를 끌거나 손잡이 버튼을 눌러 오늘과 내일 사이로 옮길 수 있어요." },
  announcements: {
    onDragStart: () => "옮길 업무를 선택했어요.",
    onDragOver: () => undefined,
    onDragEnd({ active, over }) {
      const task = active.data.current?.workTask as WorkDragTask | undefined;
      if (!task || over?.id !== otherWorkDay(task.list)) return "업무 이동을 취소했어요.";
      return otherWorkDay(task.list) === "today" ? "오늘로 옮겼어요." : "내일로 옮겼어요.";
    },
    onDragCancel: () => "업무 이동을 취소했어요.",
  },
};

export function DailyWorkMemoCard() {
  const taskTextDraft = useRef(false);
  const {
    today, date, memo, calendar, tomorrowCalendar, previousCalendarChecks,
    editing, saving, switching, loadingError, saveError,
    historyOpen, history, edit, openDate, save, reload, toggleHistory,
  } = useDailyWorkMemo(taskTextDraft);
  const id = useId();
  const movedCheckbox = useRef<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const savedAt = memo?.savedAt ? buildOliviaRuntimeContext(new Date(memo.savedAt)).localTime : "—";
  const calendarTasks = memo ? (calendar?.tasks ?? []).map(task => ({
    task,
    completed: isDailyWorkCalendarTaskDone(task, memo, previousCalendarChecks),
    defaultCompleted: previousCalendarChecks?.[task.id] ?? task.completed,
  })) : [];
  const pendingCalendar = calendarTasks.filter(entry => !entry.completed);
  const completedCalendar = calendarTasks.filter(entry => entry.completed);
  const tomorrowCalendarTasks = tomorrowCalendar?.tasks ?? [];

  function moveTask(list: DailyWorkTaskList, taskId: string, focusMovedTask = false) {
    edit(current => {
      const updated = moveDailyWorkTask(current, list, taskId);
      if (focusMovedTask && updated !== current) movedCheckbox.current = taskId;
      return updated;
    });
  }

  function handleDragEnd({ active, over }: DragEndEvent) {
    const task = active.data.current?.workTask as WorkDragTask | undefined;
    if (task?.date === date && over?.id === otherWorkDay(task.list)) moveTask(task.list, task.id);
  }

  function renderTaskCheckbox(key: string, text: string, completed: boolean, toggle: () => void) {
    return (
      <input
        className={styles.taskCheckbox}
        type="checkbox"
        aria-label={`${text} ${completed ? "완료 취소" : "완료로 표시"}`}
        checked={completed}
        ref={checkbox => {
          if (checkbox && movedCheckbox.current === key) {
            movedCheckbox.current = null;
            checkbox.focus();
          }
        }}
        onChange={event => {
          if (event.currentTarget === document.activeElement) movedCheckbox.current = key;
          toggle();
        }}
      />
    );
  }

  function renderCalendarTask(task: DailyWorkCalendarTask, completed: boolean, defaultCompleted = task.completed) {
    const key = `calendar-${task.id}`;
    return (
      <li key={key} className={styles.line}>
        <label className={styles.todo}>
          {renderTaskCheckbox(key, task.title, completed, () => edit(current => {
            const calendarChecks = { ...current.calendarChecks };
            const checked = !completed;
            if (checked === defaultCompleted) delete calendarChecks[task.id];
            else calendarChecks[task.id] = checked;
            return { ...current, calendarChecks };
          }))}
          <span>{task.title}</span>
        </label>
        <span className={styles.calendarTime}>{dailyWorkCalendarTime(task)}</span>
      </li>
    );
  }

  function renderTodayTask(item: DailyWorkItem, list: "todayTasks" | "done") {
    const completed = list === "done";
    const nextList = completed ? "todayTasks" : "done";
    return (
      <WorkTaskRow key={item.id} item={item} list={list} date={date} completed={completed}
        onMove={() => moveTask(list, item.id, true)}>
        {renderTaskCheckbox(item.id, item.text, completed, () => edit(current => {
          const task = current[list].find(row => row.id === item.id);
          return task ? {
            ...current,
            [list]: current[list].filter(row => row.id !== item.id),
            [nextList]: [...current[nextList], task],
          } : current;
        }))}
        <input
          key={item.text}
          className={styles.editLine}
          type="text"
          aria-label={`${item.text} 수정`}
          defaultValue={item.text}
          maxLength={DAILY_WORK_ITEM_LENGTH}
          onChange={event => { taskTextDraft.current = event.currentTarget.value !== item.text; }}
          onBlur={event => {
            taskTextDraft.current = false;
            const input = event.currentTarget;
            const text = input.value.trim() || item.text;
            input.value = text;
            if (text !== item.text) edit(current => ({
              ...current, [list]: current[list].map(row => row.id === item.id ? { ...row, text } : row),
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
        {!completed && item.carriedOver ? <span className={styles.rollover}>이월</span> : null}
        <button type="button" className={styles.deleteLine} aria-label={`${item.text} 삭제`} onClick={() => edit(current => ({
          ...current, [list]: current[list].filter(row => row.id !== item.id),
        }))}><Trash2 size={14} /></button>
      </WorkTaskRow>
    );
  }

  return (
    <section className={styles.card} aria-labelledby={`${id}-title`}>
      <header className={styles.header}>
        <div className={styles.title}>
          <h2 id={`${id}-title`}>업무</h2>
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
        <DndContext id={`${id}-move`} sensors={sensors} collisionDetection={pointerWithin}
          accessibility={workDragAccessibility} onDragEnd={handleDragEnd}>
          <fieldset className={styles.columns} disabled={switching}>
            <WorkDayColumn day="today" headingId={`${id}-today`}>
              <h3 id={`${id}-today`}>오늘 할 일 <span className={styles.count}>{memo.todayTasks.length + pendingCalendar.length}</span></h3>
              <p className={styles.help}>직접 추가한 미완료 할 일은 다음 날로 자동 이월돼요.</p>
              <div className={styles.columnBody}>
              <ul className={styles.items}>
                {memo.todayTasks.map(item => renderTodayTask(item, "todayTasks"))}
              </ul>
              {pendingCalendar.length ? <ul className={`${styles.items} ${styles.calendarItems}`} aria-label="캘린더 일정">
                {pendingCalendar.map(({ task, completed, defaultCompleted }) => renderCalendarTask(task, completed, defaultCompleted))}
              </ul> : null}
              {calendar?.error ? <p className={styles.help} role="status">캘린더 일정을 불러오지 못했어요.</p> : null}
              {memo.done.length + completedCalendar.length ? <section className={styles.completed} aria-labelledby={`${id}-done`}>
                <h4 id={`${id}-done`}>오늘 한 일 <span className={styles.count}>{memo.done.length + completedCalendar.length}</span></h4>
                <ul className={styles.items}>
                  {memo.done.map(item => renderTodayTask(item, "done"))}
                  {completedCalendar.map(({ task, completed, defaultCompleted }) => renderCalendarTask(task, completed, defaultCompleted))}
                </ul>
              </section> : null}
              </div>
              <AddWorkLine label="오늘 할 일 추가" onAdd={text => edit(current => ({
                ...current, todayTasks: [...current.todayTasks, workItem(text)],
              }))} />
            </WorkDayColumn>

            <WorkDayColumn day="tomorrow" headingId={`${id}-todo`}>
              <h3 id={`${id}-todo`}>내일 할 일 <span className={styles.count}>{memo.todo.length + tomorrowCalendarTasks.length}</span></h3>
              <p className={styles.help}>못 끝낸 항목은 다음 날로 자동 이월</p>
              <div className={styles.columnBody}>
              <ul className={styles.items}>
                {memo.todo.map(item => (
                  <WorkTaskRow key={item.id} item={item} list="todo" date={date} completed={item.completed}
                    onMove={() => moveTask("todo", item.id, true)}>
                    <label className={styles.todo}>
                      {renderTaskCheckbox(item.id, item.text, item.completed, () => edit(current => ({
                        ...current, todo: current.todo.map(row => row.id === item.id ? { ...row, completed: !row.completed } : row),
                      })))}
                      <span>{item.text}</span>
                    </label>
                    {item.carriedOver ? <span className={styles.rollover}>어제에서 이월</span> : null}
                  </WorkTaskRow>
                ))}
              </ul>
              {tomorrowCalendarTasks.length ? <ul className={`${styles.items} ${styles.calendarItems}`} aria-label="내일 캘린더 일정">
                {tomorrowCalendarTasks.map(task => renderCalendarTask(task, isDailyWorkCalendarTaskDone(task, memo)))}
              </ul> : null}
              {tomorrowCalendar?.error ? <p className={styles.help} role="status">내일 캘린더 일정을 불러오지 못했어요.</p> : null}
              </div>
              <AddWorkLine label="할 일 추가" onAdd={text => edit(current => ({
                ...current, todo: [...current.todo, { ...workItem(text), completed: false, carriedOver: false }],
              }))} />
            </WorkDayColumn>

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
          <WorkTaskDragPreview />
        </DndContext>
      ) : (
        <div className={styles.message}>
          {loadingError ? (
            <><span role="alert">{loadingError}</span><button type="button" onClick={reload}>다시 불러오기</button></>
          ) : <span role="status">업무를 불러오는 중이에요.</span>}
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
