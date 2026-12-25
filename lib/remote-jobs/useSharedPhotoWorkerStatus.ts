"use client";

import { useSyncExternalStore } from "react";
import type { RemoteWorkerPresence } from "@/lib/remote-jobs/workerPresence";
import { loadRemoteWorkerStatus } from "@/lib/remote-jobs/workerStatusClient";

type WorkerRow = {
  id: string;
  online: boolean | null;
  last_seen_at: string | null;
  nas_connected: boolean | null;
  nas_reconnecting?: boolean;
  worker_status: string | null;
};
type Snapshot = {
  workers: readonly RemoteWorkerPresence[];
  state: "idle" | "connected" | "reconnecting";
  /** offline: 맥스튜디오가 꺼져 알 수 없음, unknown: 켜져 있지만 아직 확인값이 없음 */
  nasTone: "ok" | "offline" | "unknown" | "error" | "reconnecting";
};

const initial: Snapshot = { workers: [], state: "idle", nasTone: "offline" };
let snapshot = initial;
let timer: ReturnType<typeof setTimeout> | undefined;
let inFlight: Promise<void> | undefined;
const subscribers = new Set<() => void>();

/** fresh: 저장해 둔 값을 건너뛰고 지금 상태를 읽는다. */
export function refreshSharedPhotoWorkerStatus(options: { fresh?: boolean } = {}): Promise<void> {
  if (inFlight) return options.fresh ? inFlight.then(() => refreshSharedPhotoWorkerStatus(options)) : inFlight;
  clearTimeout(timer);
  inFlight = loadRemoteWorkerStatus<{ workers?: WorkerRow[]; stale?: boolean }>("all=1", options).then((body) => {
    const workers = (body.workers ?? []).map((row): RemoteWorkerPresence => ({
      workerId: row.id, online: row.online, lastSeenAt: row.last_seen_at,
      nasConnected: row.nas_connected, workerStatus: row.worker_status,
    }));
    const worker = workers[0];
    const nasTone = worker?.online !== true ? "offline" : body.workers?.[0]?.nas_reconnecting ? "reconnecting" : worker.nasConnected === true ? "ok" : worker.nasConnected === false ? "error" : "unknown";
    snapshot = { workers, state: body.stale ? "reconnecting" : "connected", nasTone };
  }).catch(() => {
    snapshot = { ...snapshot, state: "reconnecting" };
  }).finally(() => {
    inFlight = undefined;
    for (const notify of subscribers) notify();
    clearTimeout(timer);
    if (subscribers.size) timer = setTimeout(() => void refreshSharedPhotoWorkerStatus(), snapshot.state === "connected" ? 30_000 : 15_000);
  });
  return inFlight;
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) void refreshSharedPhotoWorkerStatus();
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) clearTimeout(timer);
  };
}

export const NAS_STATE_LABEL: Record<Snapshot["nasTone"], string> = {
  ok: "연결", error: "연결 안 됨", offline: "확인 안 됨", unknown: "확인 중", reconnecting: "다시 연결 중",
};

const getSnapshot = () => snapshot;
const getServerSnapshot = () => initial;
export function useSharedPhotoWorkerStatus() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
