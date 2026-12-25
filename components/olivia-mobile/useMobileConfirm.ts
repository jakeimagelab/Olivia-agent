"use client";

import { useMemo } from "react";
import { useHomeDashboardData, type HomeCalendarTask } from "@/components/dashboard/HomeDashboardData";
import { useOliviaRuntimeStatus } from "@/components/olivia-os/OliviaRuntimeStatusProvider";
import { entryRowKey, mailRowKey, setHomeRowHidden, taskRowKey, useHomeConfirmActions } from "@/components/olivia-os/useHomeConfirmActions";
import { usePhotoProjectNotifications } from "@/components/photo-storage/PhotoProjectNotificationProvider";
import { splitHomeEntries } from "@/lib/olivia/desktop/homeSections";
import type { PhotoWork } from "@/lib/olivia/desktop/photoWorkTracking";
import { HOLD_MS, holdAction } from "@/lib/olivia/mobile/heldActions";
import { mobileRequest, reasonOf } from "@/lib/olivia/mobile/request";
import type { StatusPanelEntry } from "@/lib/system-status/panelTypes";
import { NAS_BLOCKED_TEXT } from "@/lib/olivia/mobile/photoTasks";
import { showUndo, updateUndo } from "./MobileUndo";
import { useMobileWorkerState } from "./MobileWorkerDots";

export type PendingMail = NonNullable<NonNullable<ReturnType<typeof useHomeDashboardData>["data"]>["mailing"]>["pending"] extends (infer T)[] | undefined ? T : never;

/** PC 홈의 '대표님 확인'과 같은 목록·같은 동작. 모바일에서는 되돌리기만 더한다. */
export function useMobileConfirm() {
  const { data, state, refresh: refreshDashboard } = useHomeDashboardData();
  const { data: panel, initialized } = useOliviaRuntimeStatus();
  const { refresh: refreshPhotos } = usePhotoProjectNotifications();
  const rows = useHomeConfirmActions();
  const { nas } = useMobileWorkerState();
  const { confirmations: all } = useMemo(() => splitHomeEntries(panel), [panel]);

  const tracked = new Set(rows.photoRows.map(({ projectId }) => projectId));
  const confirmations = all.filter((entry) => !rows.hidden[entryRowKey(entry)] && !(entry.projectId && tracked.has(entry.projectId)));
  const overdue = (data?.overdueTasks ?? []).filter((task) => !task.completed && !rows.hidden[taskRowKey(task)]);
  const mailing = (data?.mailing?.pending ?? []).filter(({ id }) => !rows.hidden[mailRowKey(id)]);
  const photoRows = rows.photoRows.filter(({ list }) => list === "confirm");
  const failed = photoRows.filter(({ result }) => result.state === "failed");

  /** 저장된 일을 반대로 저장하고, 빠진 줄을 제자리로 돌려놓는다. */
  const undoing = (key: string, request: () => Promise<unknown>, refresh: () => Promise<unknown>) => async () => {
    await request();
    await refresh();
    setHomeRowHidden(key, false);
    rows.afterChange();
  };
  const name = (entry: StatusPanelEntry) => entry.title.split(" · ").at(entry.projectId ? 0 : -1)!;
  const calendarChanged = async () => { window.dispatchEvent(new CustomEvent("olivia-calendar-updated")); await refreshDashboard(); };

  const finishTask = async (task: HomeCalendarTask, done: boolean) => {
    if (!await (done ? rows.completeTask(task) : rows.skipTask(task))) return;
    showUndo(`${task.title} — ${done ? "끝난 일정으로" : "안 한 일정으로"} 정리했어요`, undoing(taskRowKey(task), () => done
      ? mobileRequest("/api/calendar/complete", { method: "POST", body: { id: task.id, completed: false } })
      : mobileRequest("/api/calendar/not-done", { method: "DELETE", body: { id: task.id } }), calendarChanged));
  };
  const finishPhoto = async (entry: StatusPanelEntry, done: boolean) => {
    if (!await (done ? rows.completePhoto(entry) : rows.deferPhoto(entry))) return;
    showUndo(`${name(entry)} — ${done ? "이미 한 것으로 정리했어요" : "3일 뒤에 다시 물어볼게요"}`, undoing(entryRowKey(entry),
      () => mobileRequest(`/api/photo-storage/projects/${encodeURIComponent(entry.projectId!)}/restore`, { method: "POST" }), refreshPhotos));
  };
  const skipMail = async (mail: PendingMail) => {
    if (!await rows.skipMail(mail.id)) return;
    showUndo(`${mail.hospital_name || "메일"} — 안 보내는 것으로 정리했어요`, undoing(mailRowKey(mail.id),
      () => mobileRequest(`/api/mailing/${encodeURIComponent(mail.id)}/not-sending`, { method: "DELETE" }), refreshDashboard));
  };
  /** 승인·반려는 서버에서 되돌릴 수 없어, 잠깐 붙잡아 두었다가 저장한다. */
  const decide = async (entry: StatusPanelEntry, endpoint: string, approve: boolean) => {
    const key = entryRowKey(entry);
    const verb = approve ? "승인" : "반려";
    setHomeRowHidden(key, true);
    const held = holdAction(() => mobileRequest(endpoint, { method: "POST", keepalive: true }));
    const notice = showUndo(`${name(entry)} — ${HOLD_MS / 1000}초 뒤에 ${verb}해요`, () => {
      if (held.cancel()) setHomeRowHidden(key, false);
      else throw new Error(`이미 ${verb}해서 되돌릴 수 없어요.`);
    });
    try {
      if (await held.finished === "canceled") return;
      updateUndo(notice, `${name(entry)} — ${verb}했어요`);
      rows.afterChange();
    } catch (error) {
      setHomeRowHidden(key, false, reasonOf(error));
      updateUndo(notice, `${name(entry)} — ${verb}하지 못했어요`);
    }
  };

  const closeNasAsk = async (entry: StatusPanelEntry, endpoint: string) => {
    if (!await rows.runEntryAction(entry, endpoint)) return;
    showUndo("NAS 알림을 닫았어요", undoing(entryRowKey(entry), () => mobileRequest(endpoint, { method: "DELETE" }), async () => undefined));
  };

  return {
    rows, confirmations, overdue, mailing, photoRows,
    schedule: data?.todayTasks ?? [],
    count: overdue.length + confirmations.length + mailing.length + failed.length,
    loading: !initialized || state === "loading",
    /** 불러오지 못한 것이 있으면 '확인할 것이 없다'고 말하지 않는다. */
    failedToLoad: initialized && state !== "loading" && (!panel || !data),
    scheduleState: state,
    refresh: () => { void refreshDashboard(); rows.afterChange(); },
    finishTask, finishPhoto, skipMail, decide, closeNasAsk,
    startPhoto: (entry: StatusPanelEntry, index: number, work: PhotoWork) => {
      if (nas === "bad") setHomeRowHidden(entryRowKey(entry), false, NAS_BLOCKED_TEXT);
      else void rows.startPhotoWork(entry, "confirm", index, work);
    },
    retryPhoto: (projectId: string, entry: StatusPanelEntry) => {
      if (nas === "bad") setHomeRowHidden(entryRowKey(entry), false, NAS_BLOCKED_TEXT);
      else void rows.retryPhotoWork(projectId);
    },
  };
}
export type MobileConfirm = ReturnType<typeof useMobileConfirm>;
