import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeBridgeRawCopyRequestPayload } from "@/lib/remote-jobs/bridgeRawMatchRequestPayload";
import { getConfiguredWorkerId, isKnownWorkerId } from "@/lib/remoteWorkerAuth";
import { BRIDGE_RAW_COPY_ACTION, type BridgeRawCopyPayload } from "@/lib/selectMatch/bridgeRawCopyTypes";
import type { BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";

export const BRIDGE_LOCAL_WORKER_ID = "jake-macbookpro-01";

export function buildSavedBridgeRawCopy(selection: BridgeSelectionRow, preferLocal = false): BridgeRawCopyPayload {
  const nasPath = preferLocal ? null : selection.nas_path;
  const localHint = selection.local_label.split(" / ").join("/");
  const directory = nasPath || localHint;
  const folderName = directory.split("/").at(-1);
  if (!folderName || !selection.selected_files.length) throw new Error("RAW 매칭할 셀렉이 없습니다.");

  const sizes = selection.selection_state.selectedSizes ?? {};
  const selectedJpgs = selection.selected_files.map((relativePath) => {
    const size = sizes[relativePath];
    if (!Number.isSafeInteger(size) || size <= 0) throw new Error("선택한 JPG 크기를 확인할 수 없습니다. 셀렉을 다시 저장해 주세요.");
    return { relativePath, size, name: relativePath.split("/").at(-1)!, captureTimeMs: null };
  });
  return {
    sourceKind: nasPath ? "nas" : "local",
    jpgRoot: { kind: "raw", projectKey: selection.folder_key, relativePath: directory, folderName },
    selectedJpgs,
  };
}

export async function enqueueSavedBridgeRawCopy(db: SupabaseClient, selection: BridgeSelectionRow, preferLocal = false) {
  const raw = buildSavedBridgeRawCopy(selection, preferLocal);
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
