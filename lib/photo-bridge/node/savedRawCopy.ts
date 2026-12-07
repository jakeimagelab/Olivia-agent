import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeBridgeRawCopyRequestPayload } from "@/lib/remote-jobs/bridgeRawMatchRequestPayload";
import { getConfiguredWorkerId, isKnownWorkerId } from "@/lib/remoteWorkerAuth";
import { BRIDGE_RAW_COPY_ACTION } from "@/lib/selectMatch/bridgeRawCopyTypes";
import { BRIDGE_LOCAL_WORKER_ID, buildSavedBridgeRawCopy } from "@/lib/photo-bridge/rawCopyPayload";
import type { BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";

export async function enqueueSavedBridgeRawCopy(db: SupabaseClient, selection: BridgeSelectionRow, localPath?: string) {
  const raw = buildSavedBridgeRawCopy(selection, localPath);
  const payload = normalizeBridgeRawCopyRequestPayload(raw);
  const targetWorker = raw.sourceKind === "local" ? BRIDGE_LOCAL_WORKER_ID : getConfiguredWorkerId();
  if (!isKnownWorkerId(targetWorker)) throw new Error("이 Mac의 로컬 사진 Worker가 등록되어 있지 않습니다.");

  const active = await db.from("remote_jobs").select("id,status")
    .eq("action", BRIDGE_RAW_COPY_ACTION)
    .eq("target_worker", targetWorker)
    .eq("payload->jpgRoot->>projectKey", selection.folder_key)
    .in("status", ["QUEUED", "RUNNING"]).limit(1).maybeSingle();
  if (active.error) throw active.error;
  if (active.data) throw new Error("같은 폴더의 RAW 매칭이 이미 대기 중이거나 실행 중입니다.");

  const { data, error } = await db.from("remote_jobs").insert({
    action: BRIDGE_RAW_COPY_ACTION, payload, target_worker: targetWorker, status: "QUEUED",
  }).select("id,status").single();
  if (error || !data) throw error ?? new Error("RAW 매칭 작업을 등록하지 못했습니다.");
  return data as { id: string; status: string };
}
