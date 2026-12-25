import type { SupabaseClient } from "@supabase/supabase-js";
import { getConfiguredWorkerId } from "@/lib/remoteWorkerAuth";
import { NAS_RECONNECT_ACTION, SELF_CHECK_ACTION } from "@/lib/remote-jobs/internalActions";
import { parseWorkerSelfCheck } from "@/lib/remote-jobs/selfCheck";
import { isRemoteWorkerOnline } from "@/lib/remote-jobs/workerPresence";

export type MacStudioCheckKind = "check" | "reconnect";
export type MacStudioCheckRequest = { jobId: string } | { problem: string } | { connected: true };

const SELF_CHECK_COLUMN_MISSING = /self_check/u;

/** 점검이나 NAS 재연결을 워커에 맡긴다. 이미 맡긴 것이 있으면 하나 더 만들지 않는다. */
export async function requestMacStudioCheck(db: SupabaseClient, kind: MacStudioCheckKind, options: { fromChat?: boolean } = {}): Promise<MacStudioCheckRequest> {
  const workerId = getConfiguredWorkerId();
  const { data: worker, error } = await db.from("remote_workers").select("last_seen_at,nas_connected,self_check").eq("worker_id", workerId).maybeSingle();
  if (error) {
    if (SELF_CHECK_COLUMN_MISSING.test(error.message)) return { problem: "점검 결과를 담을 칸이 아직 없어요. Supabase에 SQL을 먼저 적용해 주세요." };
    throw new Error(error.message);
  }
  if (isRemoteWorkerOnline(worker?.last_seen_at) !== true) return { problem: "맥스튜디오가 응답하지 않아요. 켜져 있는지 확인해 주세요." };
  if (!parseWorkerSelfCheck(worker?.self_check)) return { problem: "맥스튜디오 워커를 먼저 업데이트해 주세요. 지금 버전은 이 기능을 몰라요." };
  if (kind === "reconnect" && worker?.nas_connected === true) return { connected: true };

  const action = kind === "reconnect" ? NAS_RECONNECT_ACTION : SELF_CHECK_ACTION;
  const { data: waiting, error: waitingError } = await db.from("remote_jobs").select("id").eq("action", action).eq("target_worker", workerId)
    .in("status", ["QUEUED", "RUNNING"]).order("created_at", { ascending: false }).limit(1);
  if (waitingError) throw new Error(waitingError.message);
  if (waiting?.[0]) return { jobId: String(waiting[0].id) };
  const { data: job, error: insertError } = await db.from("remote_jobs")
    .insert({ action, payload: options.fromChat ? { from_chat: true } : {}, target_worker: workerId, status: "QUEUED" }).select("id").single();
  if (insertError) throw new Error(insertError.message);
  return { jobId: String(job.id) };
}
