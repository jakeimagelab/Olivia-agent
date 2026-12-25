import type { SupabaseClient } from "@supabase/supabase-js";
import { getConfiguredWorkerId } from "@/lib/remoteWorkerAuth";
import { isRemoteWorkerOnline } from "./workerPresence";

/** 켜져 있는 워커가 NAS가 없다고 보고했을 때만 true. 모르는 상태를 끊겼다고 하지 않는다. */
export async function isWorkerNasDisconnected(db: SupabaseClient): Promise<boolean> {
  const { data, error } = await db.from("remote_workers").select("last_seen_at,nas_connected").eq("worker_id", getConfiguredWorkerId()).maybeSingle();
  if (error) throw error;
  return isRemoteWorkerOnline(data?.last_seen_at) === true && data?.nas_connected === false;
}
