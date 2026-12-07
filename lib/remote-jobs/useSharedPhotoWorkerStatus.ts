"use client";

import { useSyncExternalStore } from "react";
import type { RemoteWorkerPresence } from "@/lib/remote-jobs/workerPresence";
import { loadRemoteWorkerStatus } from "@/lib/remote-jobs/workerStatusClient";

type WorkerRow = {
  id: string;
  online: boolean | null;
  last_seen_at: string | null;
  nas_connected: boolean | null;
  worker_status: string | null;
};
type Snapshot = {
  workers: readonly RemoteWorkerPresence[];
  state: "idle" | "connected" | "reconnecting";
  nasTone: "ok" | "offline" | "error";
};

const initial: Snapshot = { workers: [], state: "idle", nasTone: "offline" };
let snapshot = initial;
let timer: ReturnType<typeof setTimeout> | undefined;
let inFlight: Promise<void> | undefined;
const subscribers = new Set<() => void>();

export function refreshSharedPhotoWorkerStatus() {
  if (inFlight) return;
  clearTimeout(timer);
  inFlight = loadRemoteWorkerStatus<{ workers?: WorkerRow[]; stale?: boolean }>("all=1").then((body) => {
    const workers = (body.workers ?? []).map((row): RemoteWorkerPresence => ({
      workerId: row.id, online: row.online, lastSeenAt: row.last_seen_at,
      nasConnected: row.nas_connected, workerStatus: row.worker_status,
    }));
    const worker = workers[0];
    const nasTone = worker?.online !== true ? "offline" : worker.nasConnected === false ? "error" : "ok";
    snapshot = { workers, state: body.stale ? "reconnecting" : "connected", nasTone };
  }).catch(() => {
    snapshot = { ...snapshot, state: "reconnecting" };
  }).finally(() => {
    inFlight = undefined;
    for (const notify of subscribers) notify();
    if (subscribers.size) timer = setTimeout(refreshSharedPhotoWorkerStatus, snapshot.state === "connected" ? 30_000 : 15_000);
  });
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) refreshSharedPhotoWorkerStatus();
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) clearTimeout(timer);
  };
}

const getSnapshot = () => snapshot;
const getServerSnapshot = () => initial;
export function useSharedPhotoWorkerStatus() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
