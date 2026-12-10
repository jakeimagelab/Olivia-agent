"use client";

import { BRIDGE_STANDALONE_TOOL_TITLES } from "@/lib/photo-bridge/photoToolLink";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import { useBackgroundJobsStore, type BackgroundJobStatus } from "@/lib/store/useBackgroundJobsStore";

export function readFinishedBridgeChatJob(id: string) {
  try {
    const raw = sessionStorage.getItem(`olivia-bridge:chat-job:${id}`);
    return raw ? JSON.parse(raw) as { state: Exclude<BackgroundJobStatus, "running">; text: string; current: number; total: number } : undefined;
  } catch {
    return undefined;
  }
}

export function bridgeChatProjectId(id: string) {
  try {
    return sessionStorage.getItem(`olivia-bridge:chat-project:${id}`) ?? undefined;
  } catch {
    return undefined;
  }
}

export function trackBridgeChatProject(id: string, projectId: string) {
  useBackgroundJobsStore.getState().updateJob(id, { bridgeProjectId: projectId });
  try {
    sessionStorage.setItem(`olivia-bridge:chat-project:${id}`, projectId);
  } catch {
    // The open chat can still follow the project through the in-memory job.
  }
}

export function trackBridgeChatRemoteJob(id: string, remoteJobId: string) {
  useBackgroundJobsStore.getState().updateJob(id, { remoteJobId });
}

export function reportBridgeChatJob(
  task: Pick<BridgeChatTaskHandoff, "id" | "task" | "count" | "href"> | undefined,
  status: BackgroundJobStatus,
  message: string,
  current = 0,
  total = task?.count ?? 0,
  cancelRef?: { current: boolean },
  onCancel?: () => void,
) {
  if (!task) return;
  const { id } = task;
  if (status !== "running") {
    try {
      sessionStorage.setItem(`olivia-bridge:chat-job:${id}`, JSON.stringify({ state: status, text: message, current, total }));
      sessionStorage.removeItem(`olivia-bridge:chat-project:${id}`);
    } catch {
      // The active conversation still reads the in-memory result.
    }
  }
  const store = useBackgroundJobsStore.getState();
  if (!store.jobs[id]) {
    store.startJob({ id, status, cur: current, total, msg: message, label: task.task === "classification-review" ? "분류 검토" : BRIDGE_STANDALONE_TOOL_TITLES[task.task],
      returnPath: task.href ?? location.pathname + location.search, cancelable: Boolean(cancelRef || onCancel), cancelRef: cancelRef ?? { current: false }, onCancel });
  } else {
    store.updateJob(id, { cur: current, total, msg: message });
    if (status !== "running") store.finishJob(id, status);
  }
}
