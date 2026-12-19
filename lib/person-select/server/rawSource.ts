import { setTimeout as delay } from "node:timers/promises";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getConfiguredWorkerId } from "@/lib/remoteWorkerAuth";
import { isRemoteWorkerOnline } from "@/lib/remote-jobs/workerPresence";
import { normalizeRemoteNasRelativePath } from "@/lib/remote-nas/path";
import { originalManifestFingerprint, readOriginalManifest } from "./originalManifest";

export class RawSourceError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}

export function isJpgFolderPath(path: unknown): path is string {
  if (typeof path !== "string" || path.length > 2048 || path.trim() !== path || !/^root-\d+\/.+$/u.test(path)) return false;
  try { return normalizeRemoteNasRelativePath(path) === path; } catch { return false; }
}

async function verifyOnWorker(db: SupabaseClient, eventId: string, path: string, signal: AbortSignal) {
  const workerId = getConfiguredWorkerId();
  const { data: worker, error: presenceError } = await db.from("remote_workers")
    .select("last_seen_at").eq("worker_id", workerId).maybeSingle();
  if (presenceError) throw presenceError;
  if (!isRemoteWorkerOnline(worker?.last_seen_at)) throw new RawSourceError("Mac Studio 연결을 확인한 후 다시 시도해 주세요.");
  const action = "PERSON_SELECT_LIST_FOLDER";
  const { data: job, error } = await db.from("remote_jobs").insert({
    action, target_worker: workerId, status: "QUEUED",
    payload: { remote_path: path, folders_only: true, verify_originals_for: eventId },
  }).select("id").single();
  if (error || !job) throw error ?? new Error("Folder verification unavailable");

  const deadline = Date.now() + 42_000;
  while (Date.now() < deadline) {
    await delay(850, undefined, { signal });
    const { data, error: readError } = await db.from("remote_jobs").select("status,result")
      .eq("id", job.id).eq("target_worker", workerId).eq("action", action).single();
    if (readError || !data) throw readError ?? new Error("Missing verification job");
    if (data.status === "QUEUED" || data.status === "RUNNING") continue;
    if (data.status !== "COMPLETED") throw new RawSourceError("Mac Studio에서 JPG 폴더를 확인하지 못했습니다. 드라이브와 폴더를 확인해 주세요.");
    const result = typeof data.result === "string" ? JSON.parse(data.result) : data.result;
    if (result?.mode !== "person-select-originals" || result.eventId !== eventId || result.path !== path
      || !Number.isSafeInteger(result.verifiedCount) || !Number.isSafeInteger(result.total)
      || result.verifiedCount < 0 || result.total < result.verifiedCount) {
      throw new RawSourceError("Mac Studio에서 원본 대조 결과를 받지 못했습니다. 워커 버전을 확인해 주세요.", 502);
    }
    return result;
  }
  throw new RawSourceError("Mac Studio의 폴더 확인이 지연되고 있습니다. 잠시 후 다시 시도해 주세요.", 504);
}

export async function connectRawSource(
  db: SupabaseClient, eventId: string, path: string, previous: string | null, signal: AbortSignal,
) {
  if (!isJpgFolderPath(path)) throw new RawSourceError("Mac Studio의 JPG 원본 폴더를 선택해 주세요.", 400);
  const changed = new RawSourceError("다른 작업에서 프로젝트가 변경됐습니다. 새로고침 후 다시 확인해 주세요.");
  const { data: event, error } = await db.from("person_select_events")
    .select("source_relative_path,raw_match_result,raw_matched_at").eq("id", eventId).maybeSingle();
  if (error) throw error;
  if (!event) throw new RawSourceError("프로젝트를 찾을 수 없습니다.", 404);
  if ((event.source_relative_path || null) !== previous) throw changed;
  if (previous && previous !== path && event.raw_match_result?.mode === "mark" && event.raw_match_result.markedSidecars?.length) {
    throw new RawSourceError("기존 폴더에 로우 셀렉 표시가 있습니다. 표시를 지운 뒤 폴더를 변경해 주세요.");
  }
  const result = await verifyOnWorker(db, eventId, path, signal);
  if (!result.total) throw new RawSourceError("프로젝트에 등록된 JPG가 없습니다.");
  if (result.total !== result.verifiedCount) {
    throw new RawSourceError(`프로젝트 사진 ${result.total.toLocaleString("ko-KR")}장 중 ${(result.total - result.verifiedCount).toLocaleString("ko-KR")}장을 확인하지 못했습니다. 전체 JPG가 들어 있는 원본 폴더를 선택해 주세요.`, 422);
  }
  const files = await readOriginalManifest(db, eventId);
  if (files.length !== result.total || originalManifestFingerprint(files) !== result.fingerprint) throw changed;
  signal.throwIfAborted();
  // Only the pointer changes. Keep uploaded paths, customer choices and RAW undo history intact.
  let update = db.from("person_select_events").update({ source_relative_path: path }).eq("id", eventId);
  update = event.source_relative_path === null
    ? update.is("source_relative_path", null) : update.eq("source_relative_path", event.source_relative_path);
  update = event.raw_matched_at === null ? update.is("raw_matched_at", null) : update.eq("raw_matched_at", event.raw_matched_at);
  const { data: saved, error: saveError } = await update.select("source_relative_path").maybeSingle();
  if (saveError) throw saveError;
  if (!saved) throw changed;
  return { source_relative_path: saved.source_relative_path, verifiedCount: files.length };
}
