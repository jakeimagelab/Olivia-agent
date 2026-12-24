"use client";

import { useState, type FormEvent } from "react";
import { useHomeDashboardData, type HomeCalendarTask } from "@/components/dashboard/HomeDashboardData";
import { scheduleRequestText } from "@/lib/olivia/desktop/homeSections";
import { useOliviaConversationStore } from "@/lib/store/useOliviaConversationStore";
import { useDesktopAppLauncher } from "./useDesktopAppLauncher";
import styles from "./DesktopHome.module.css";

const CATEGORY_LABELS: Record<string, string> = { shooting: "촬영", client: "고객/미팅", admin: "행정", personal: "개인", general: "기타" };

type Draft = { title: string; date: string; time: string; end_time: string; location: string; memo: string };

function toDraft(task: HomeCalendarTask): Draft {
  return {
    title: task.title,
    date: task.date?.slice(0, 10) ?? "",
    time: task.time?.slice(0, 5) ?? "",
    end_time: task.end_time?.slice(0, 5) ?? "",
    location: task.location ?? "",
    memo: task.memo ?? "",
  };
}

function ScheduleEditor({ task, onClose }: { task: HomeCalendarTask; onClose: () => void }) {
  const launchHref = useDesktopAppLauncher();
  const [initial] = useState(() => toDraft(task));
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // 바꾼 칸만 보낸다. 날짜·시간을 그대로 보내면 이미 울린 알림이 다시 예약된다.
  const changes = (Object.keys(draft) as (keyof Draft)[]).filter((key) => draft[key].trim() !== initial[key].trim());
  const field = (key: keyof Draft) => ({
    value: draft[key],
    disabled: saving,
    onChange: (event: { target: { value: string } }) => setDraft((current) => ({ ...current, [key]: event.target.value })),
  });

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !changes.length) return;
    if (!draft.title.trim() || !draft.date) { setError("제목과 날짜를 입력해 주세요."); return; }
    setSaving(true);
    setError("");
    try {
      const response = await fetch("/api/calendar", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: task.id, ...Object.fromEntries(changes.map((key) => [key, draft[key].trim() || null])) }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.ok) throw new Error(result?.error || "일정을 저장하지 못했어요.");
      window.dispatchEvent(new CustomEvent("olivia-calendar-updated", { detail: { taskId: task.id } }));
      onClose();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "일정을 저장하지 못했어요.");
      setSaving(false);
    }
  };

  return (
    <form className={styles.editor} onSubmit={(event) => void save(event)} aria-label={`${task.title} 일정 수정`}>
      <label className={styles.wide}>제목<input type="text" {...field("title")} /></label>
      <label>날짜<input type="date" {...field("date")} /></label>
      <label>시작<input type="time" {...field("time")} /></label>
      <label>종료<input type="time" {...field("end_time")} /></label>
      <label className={styles.wide}>장소<input type="text" {...field("location")} /></label>
      <label className={styles.wide}>메모<textarea rows={2} {...field("memo")} /></label>
      {error ? <p role="alert" className={styles.error}>{error}</p> : null}
      <div className={styles.editorActions}>
        <button type="button" className={styles.weakButton} onClick={() => launchHref("/calendar", "일정")}>일정 화면에서 보기</button>
        <button type="button" className={styles.weakButton} disabled={saving} onClick={onClose}>닫기</button>
        <button type="submit" className={styles.outlineButton} disabled={saving || !changes.length} title={changes.length ? undefined : "바꾼 내용이 없어요"}>{saving ? "저장 중…" : "저장"}</button>
      </div>
    </form>
  );
}

export function HomeScheduleSection() {
  const { data, state, error, savingTaskIds, setTaskCompleted } = useHomeDashboardData();
  const sendMessage = useOliviaConversationStore((store) => store.sendMessage);
  const isSending = useOliviaConversationStore((store) => store.isSending);
  const [openId, setOpenId] = useState<string | null>(null);
  const [text, setText] = useState("");
  const schedule = data?.todayTasks ?? [];
  const overdueIds = new Set((data?.overdueTasks ?? []).filter(({ completed }) => !completed).map(({ id }) => id));

  const add = (event: FormEvent) => {
    event.preventDefault();
    const message = scheduleRequestText(text);
    if (!message || isSending) return;
    setText("");
    void sendMessage(message);
  };

  return <>
    {state === "loading" ? <p className={styles.empty}>일정을 불러오는 중이에요</p> : null}
    {state === "error" ? <p className={styles.empty}>일정을 불러오지 못했어요.</p> : null}
    {data && !schedule.length ? <p className={styles.empty}>오늘 예정된 일정이 없습니다.</p> : null}
    {schedule.map((task) => (
      <div key={task.id} className={styles.item}>
        <div className={styles.row} data-done={task.completed || undefined}>
          <button type="button" className={styles.rowMain} aria-expanded={openId === task.id} onClick={() => setOpenId(openId === task.id ? null : task.id)}>
            <time>{task.time?.slice(0, 5) || "종일"}</time>
            <span className={styles.rowText}>
              <strong>{task.title}</strong>
              <small>{overdueIds.has(task.id) ? "시간이 지났어요 · " : ""}{task.location || CATEGORY_LABELS[task.category ?? ""] || "일정"}</small>
            </span>
          </button>
          <label className={styles.check} title={task.completed ? "완료됨" : "완료로 체크"}>
            <input type="checkbox" checked={task.completed} disabled={savingTaskIds.has(task.id)} aria-label={`${task.title} 완료`}
              onChange={(event) => void setTaskCompleted(task.id, event.target.checked)} />
          </label>
        </div>
        {openId === task.id ? <ScheduleEditor task={task} onClose={() => setOpenId(null)} /> : null}
      </div>
    ))}
    {data && error ? <p role="alert" className={styles.error}>{error}</p> : null}
    <form className={styles.addForm} onSubmit={add}>
      <input type="text" value={text} onChange={(event) => setText(event.target.value)} aria-label="일정 추가" placeholder="+ 일정 추가 — “내일 오후 3시 서울온안과 촬영”"
        onKeyDown={(event) => { if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault(); }} />
      {text.trim() ? <button type="submit" className={styles.outlineButton} disabled={isSending} title={isSending ? "앞의 답변이 끝나면 등록할 수 있어요" : undefined}>등록</button> : null}
    </form>
  </>;
}
