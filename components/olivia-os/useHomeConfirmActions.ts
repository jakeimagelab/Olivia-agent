"use client";

import { useCallback, useEffect } from "react";
import { create } from "zustand";
import { useHomeDashboardData, type HomeCalendarTask } from "@/components/dashboard/HomeDashboardData";
import { usePhotoProjectNotifications } from "@/components/photo-storage/PhotoProjectNotificationProvider";
import { photoWorkState, type PhotoWork } from "@/lib/olivia/desktop/photoWorkTracking";
import { checkHomeAsksNow } from "@/lib/olivia/homeAskClient";
import type { StatusPanelEntry } from "@/lib/system-status/panelTypes";
import { useOliviaRuntimeStatus } from "./OliviaRuntimeStatusProvider";
import { PHOTO_TASK_JOBS_CHANGED } from "./usePhotoTaskJobs";

const FOLLOW_MS = 4_000;
const DONE_VISIBLE_MS = 4_000;

export type HomeRowList = "confirm" | "continue";
export type TrackedPhotoRow = { entry: StatusPanelEntry; list: HomeRowList; index: number; work: PhotoWork; starting: boolean };
type RowState = { hidden: Record<string, true>; errors: Record<string, string>; tracked: Record<string, TrackedPhotoRow> };

// 다른 화면을 다녀와도 진행 막대가 이어지게 화면 밖에 둔다.
const useRowStore = create<RowState>(() => ({ hidden: {}, errors: {}, tracked: {} }));
const without = <T,>(record: Record<string, T>, key: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== key)) as Record<string, T>;

/** 같은 폴더라도 상태가 바뀐 뒤 다시 나온 줄은 새 줄로 본다. 그래서 바뀐 시각까지 열쇠에 넣는다. */
export const entryRowKey = (entry: StatusPanelEntry) => `${entry.id}|${entry.createdAt ?? ""}`;
export const taskRowKey = (task: HomeCalendarTask) => `task:${task.id}|${task.date ?? ""}`;
export const mailRowKey = (id: string) => `mail:${id}`;

async function post(endpoint: string, body?: Record<string, unknown>) {
  const response = await fetch(endpoint, { method: "POST", ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const result = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
  if (!response.ok || !result?.ok) throw new Error(result?.error || "처리하지 못했어요. 다시 눌러 주세요.");
}

const reasonOf = (error: unknown) => error instanceof Error ? error.message : "처리하지 못했어요. 다시 눌러 주세요.";

/** 목록에서 줄을 빼거나(true) 이유와 함께 제자리로 되돌린다(false). 되돌리기가 있는 모바일 확인 시트가 쓴다. */
export function setHomeRowHidden(key: string, hide: boolean, error?: string) {
  useRowStore.setState((state) => ({
    hidden: hide ? { ...state.hidden, [key]: true } : without(state.hidden, key),
    errors: error ? { ...state.errors, [key]: error } : without(state.errors, key),
  }));
}

/** 홈 목록의 줄에서 바로 끝내는 동작. 누르면 줄이 먼저 빠지고, 실패하면 이유와 함께 제자리로 돌아온다. */
export function useHomeConfirmActions() {
  const { hidden, errors, tracked } = useRowStore();
  const { data: panel, refresh: refreshStatus } = useOliviaRuntimeStatus();
  const { refresh: refreshDashboard, setTaskCompleted } = useHomeDashboardData();
  const photo = usePhotoProjectNotifications();
  const { approve, retry, complete, defer, refresh: refreshPhotos } = photo;

  const afterChange = useCallback(() => {
    void refreshStatus({ force: true });
    window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
    void checkHomeAsksNow().catch((error) => { console.error("[home] 채팅 질문 갱신 실패", error); });
  }, [refreshStatus]);

  /** 저장까지 끝났으면 true. */
  const finishRow = useCallback(async (key: string, action: () => Promise<unknown>) => {
    if (useRowStore.getState().hidden[key]) return false;
    useRowStore.setState((state) => ({ hidden: { ...state.hidden, [key]: true }, errors: without(state.errors, key) }));
    try {
      await action();
      afterChange();
      return true;
    } catch (error) {
      useRowStore.setState((state) => ({ hidden: without(state.hidden, key), errors: { ...state.errors, [key]: reasonOf(error) } }));
      return false;
    }
  }, [afterChange]);

  const startPhotoWork = useCallback(async (entry: StatusPanelEntry, list: HomeRowList, index: number, work: PhotoWork) => {
    const id = entry.projectId;
    if (!id || useRowStore.getState().tracked[id]) return;
    const key = entryRowKey(entry);
    useRowStore.setState((state) => ({ tracked: { ...state.tracked, [id]: { entry, list, index, work, starting: true } }, errors: without(state.errors, key) }));
    try {
      await approve(id);
      useRowStore.setState((state) => ({ tracked: { ...state.tracked, [id]: { entry, list, index, work, starting: false } } }));
      afterChange();
    } catch (error) {
      useRowStore.setState((state) => ({ tracked: without(state.tracked, id), errors: { ...state.errors, [key]: reasonOf(error) } }));
    }
  }, [afterChange, approve]);

  const retryPhotoWork = useCallback(async (id: string) => {
    const row = useRowStore.getState().tracked[id];
    if (!row || row.starting) return;
    const key = entryRowKey(row.entry);
    const setStarting = (starting: boolean) => useRowStore.setState((state) => ({ tracked: { ...state.tracked, [id]: { ...row, starting } } }));
    useRowStore.setState((state) => ({ errors: without(state.errors, key) }));
    setStarting(true);
    try { await retry(id); afterChange(); }
    catch (error) { useRowStore.setState((state) => ({ errors: { ...state.errors, [key]: reasonOf(error) } })); }
    finally { setStarting(false); }
  }, [afterChange, retry]);

  const dropPhotoWork = useCallback((id: string) => useRowStore.setState((state) => ({ tracked: without(state.tracked, id) })), []);

  const photoRows = Object.entries(tracked).map(([projectId, row]) => ({
    projectId, ...row,
    result: row.starting
      ? { state: "running" as const, text: `${row.work} 시작하는 중`, percent: null }
      : photoWorkState(row.work, photo.projects.find(({ id }) => id === projectId), panel?.progress, panel?.panelIssues),
  }));

  const following = photoRows.some(({ result }) => result.state === "running");
  useEffect(() => {
    if (!following) return;
    let active = true;
    let timer: number;
    // 앞 조회가 끝난 뒤에만 다시 읽어, 느린 연결에서 조회가 겹쳐 취소되지 않게 한다.
    const read = async () => {
      if (document.visibilityState === "visible") await Promise.all([refreshPhotos(), refreshStatus({ force: true })]);
      if (active) timer = window.setTimeout(() => void read(), FOLLOW_MS);
    };
    timer = window.setTimeout(() => void read(), FOLLOW_MS);
    return () => { active = false; window.clearTimeout(timer); };
  }, [following, refreshPhotos, refreshStatus]);

  const doneIds = photoRows.filter(({ result }) => result.state === "done").map(({ projectId }) => projectId).join();
  useEffect(() => {
    if (!doneIds) return;
    const timer = window.setTimeout(() => { for (const id of doneIds.split(",")) dropPhotoWork(id); }, DONE_VISIBLE_MS);
    return () => window.clearTimeout(timer);
  }, [doneIds, dropPhotoWork]);

  return {
    hidden, errors, photoRows, afterChange, startPhotoWork, retryPhotoWork, dropPhotoWork,
    completePhoto: (entry: StatusPanelEntry) => finishRow(entryRowKey(entry), () => complete(entry.projectId!)),
    deferPhoto: (entry: StatusPanelEntry) => finishRow(entryRowKey(entry), () => defer(entry.projectId!)),
    runEntryAction: (entry: StatusPanelEntry, endpoint: string) => finishRow(entryRowKey(entry), () => post(endpoint)),
    completeTask: (task: HomeCalendarTask) => finishRow(taskRowKey(task), async () => {
      if (!await setTaskCompleted(task.id, true)) throw new Error("완료로 저장하지 못했어요. 다시 눌러 주세요.");
    }),
    skipTask: (task: HomeCalendarTask) => finishRow(taskRowKey(task), async () => { await post("/api/calendar/not-done", { id: task.id }); await refreshDashboard(); }),
    skipMail: (id: string) => finishRow(mailRowKey(id), async () => { await post(`/api/mailing/${encodeURIComponent(id)}/not-sending`); await refreshDashboard(); }),
  };
}
