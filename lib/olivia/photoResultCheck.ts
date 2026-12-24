import type { SupabaseClient } from "@supabase/supabase-js";
import { getOrCreateAssistantConversation, saveAssistantMessage } from "@/lib/assistant/conversations/service";
import { ensurePrimaryAssistantOwner } from "@/lib/assistant/owners/service";
import type { PhotoResultCheckProject } from "@/lib/photo-classifier/node/photoResultCheck";
import { acknowledgePhotoStorageEvents } from "@/lib/photo-storage/server";
import { PHOTO_CHECK_RESULTS_ACTION } from "@/lib/remote-jobs/internalActions";
import { isRemoteWorkerOnline } from "@/lib/remote-jobs/workerPresence";
import { getConfiguredWorkerId } from "@/lib/remoteWorkerAuth";

const CHECK_INTERVAL_MS = 4 * 60 * 60_000;
const PENDING_STATUSES = ["READY", "DEFERRED", "MERGE_COMPLETED"];

/** 확인 목록의 폴더가 실제로 이미 정리됐는지 워커에 4시간에 한 번만 묻는다. 물었으면 true. */
export async function requestPhotoResultCheck(db: SupabaseClient, now = Date.now()): Promise<boolean> {
  const workerId = getConfiguredWorkerId();
  const { data: worker, error: workerError } = await db.from("remote_workers").select("last_seen_at,nas_connected").eq("worker_id", workerId).maybeSingle();
  if (workerError) throw workerError;
  // NAS 상태를 보내지 않는 워커는 이 확인 작업도 모르는 예전 버전이다.
  if (isRemoteWorkerOnline(worker?.last_seen_at) !== true || typeof worker?.nas_connected !== "boolean") return false;
  const { data: recent, error: recentError } = await db.from("remote_jobs").select("id").eq("action", PHOTO_CHECK_RESULTS_ACTION)
    .gte("created_at", new Date(now - CHECK_INTERVAL_MS).toISOString()).limit(1);
  if (recentError) throw recentError;
  if (recent?.length) return false;
  const { data, error } = await db.from("photo_storage_projects").select("id,status,source_relative_path,updated_at")
    .in("status", PENDING_STATUSES).is("notification_dismissed_at", null).order("updated_at", { ascending: false }).limit(100);
  if (error) throw error;
  const projects = ((data ?? []) as PhotoResultCheckProject[]).filter(({ source_relative_path }) => Boolean(source_relative_path));
  if (!projects.length) return false;
  const { error: insertError } = await db.from("remote_jobs").insert({
    action: PHOTO_CHECK_RESULTS_ACTION, payload: { projects }, target_worker: workerId, status: "QUEUED",
  });
  if (insertError) throw insertError;
  return true;
}

function line(names: string[], work: string) {
  if (!names.length) return "";
  return `${names[0]}${names.length > 1 ? ` 외 ${names.length - 1}건은` : " 폴더는"} 이미 ${work}돼 있어서 확인 목록에서 뺐어요.`;
}

/** 이미 끝난 폴더를 [이미 했음]과 똑같이 알림에서만 뺀다. 묻는 사이에 바뀐 폴더는 건드리지 않는다. */
export async function applyPhotoResultCheck(db: SupabaseClient, job: { id: string; payload: unknown }, result: unknown): Promise<number> {
  const asked = (job.payload as { projects?: PhotoResultCheckProject[] } | null)?.projects ?? [];
  const done = (result as { doneProjectIds?: unknown } | null)?.doneProjectIds;
  if (!Array.isArray(done)) return 0;
  const closed: Array<{ id: string; name: string; status: string }> = [];
  for (const project of asked.filter(({ id }) => done.includes(id))) {
    const now = new Date().toISOString();
    const { data, error } = await db.from("photo_storage_projects")
      .update({ notification_dismissed_at: now, notification_deferred_until: null, updated_at: now })
      .eq("id", project.id).eq("status", project.status).eq("updated_at", project.updated_at).is("notification_dismissed_at", null)
      .select("id,project_name").maybeSingle();
    if (error) throw error;
    if (data) closed.push({ id: project.id, name: String(data.project_name || "이름 없는 폴더"), status: project.status });
  }
  if (!closed.length) return 0;
  await acknowledgePhotoStorageEvents(db, closed.map(({ id }) => id)).catch((error) => { console.error("[photo-result-check] 알림 정리 실패", error); });
  const names = (classified: boolean) => closed.filter(({ status }) => (status === "MERGE_COMPLETED") === classified).map(({ name }) => name);
  const text = [line(names(false), "JPG정리"), line(names(true), "분류")].filter(Boolean).join(" ");
  const owner = await ensurePrimaryAssistantOwner(db);
  const conversation = await getOrCreateAssistantConversation(db, owner.id);
  await saveAssistantMessage(db, {
    ownerId: owner.id, conversationId: conversation.id, role: "assistant", channel: "web", content: text,
    externalMessageId: `photo-result-check:${job.id}`,
    metadata: { blocks: [{ type: "text", text }], routeDecision: "PHOTO_RESULT_CHECK" },
  });
  return closed.length;
}
