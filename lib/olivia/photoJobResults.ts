import type { SupabaseClient } from "@supabase/supabase-js";
import { saveAssistantMessage } from "@/lib/assistant/conversations/service";
import { bridgeProjectProgress, type BridgeProjectDetail } from "@/lib/photo-bridge/chatPhotoProgress";
import type { TrackedPhotoJob } from "@/lib/olivia/v2/verifiedWork";

type TrackingMessage = { id: string; owner_id: string; conversation_id: string; metadata: { trackedPhotoJobs?: TrackedPhotoJob[] } | null };
type ProjectRow = BridgeProjectDetail & {
  project_name?: string | null;
  merge_job_id?: string | null;
  copy_job_id?: string | null;
  classify_job_id?: string | null;
};

type OperationJob = { status: string; message?: string | null; error?: string | null; payload?: Record<string, unknown> | null; result?: Record<string, unknown> | null };

/** Mac Studio 작업 한 건이 실제로 돌려준 장수와 실패 이유만 옮긴다. */
export function operationJobOutcome(job: OperationJob): { state: "done" | "error"; text: string } | null {
  if (!["COMPLETED", "FAILED", "CANCELED"].includes(job.status)) return null;
  const result = job.result ?? {};
  const count = (key: string) => typeof result[key] === "number" ? result[key] as number : undefined;
  const reason = [job.error, result.error, job.message].find((value): value is string => typeof value === "string" && Boolean(value.trim()));
  if (job.status === "CANCELED") return { state: "error", text: reason || "작업이 취소됐어요." };
  if (job.status === "FAILED" || result.ok === false) return { state: "error", text: reason || "실패 이유가 기록되지 않았어요." };
  const missing = Array.isArray(result.missingNames) ? result.missingNames.length : 0;
  const matched = count("matchedCount");
  const text = matched !== undefined ? `선택 ${count("selectedCount") ?? matched}장 중 RAW ${matched}장을 맞췄어요.${missing ? ` 못 찾은 RAW ${missing}장` : ""}`
    : count("completedCount") !== undefined ? `${count("completedCount")}장을 마쳤어요.${count("failedCount") ? ` 실패 ${count("failedCount")}장` : ""}`
    : count("analyzedCount") !== undefined ? `${count("analyzedCount")}장을 분석했어요.`
    : count("selectedCount") !== undefined ? `${count("totalCount") ?? 0}장 중 ${count("selectedCount")}장을 골랐어요.`
    : "작업을 마쳤어요.";
  return { state: "done", text };
}

const TRACKING_COLUMNS = "id,owner_id,conversation_id,metadata";

async function saveJobResult(db: SupabaseClient, message: TrackingMessage, job: TrackedPhotoJob, key: string, text: string): Promise<boolean> {
  const saved = await saveAssistantMessage(db, {
    ownerId: message.owner_id,
    conversationId: message.conversation_id,
    role: "assistant",
    content: text,
    channel: "web",
    externalMessageId: `job-result:${message.id}:${job.id}:${key}`,
    metadata: { blocks: [{ type: "text", text }], routeDecision: "PHOTO_JOB_RESULT", photoJobId: job.id },
  });
  return !saved.duplicate;
}

async function reportTrackedJob(db: SupabaseClient, message: TrackingMessage, job: TrackedPhotoJob): Promise<boolean> {
  if (job.task === "operation") {
    const { data, error } = await db.from("remote_jobs").select("id,status,message,error,payload,result").eq("id", job.id).maybeSingle();
    if (error) throw error;
    const outcome = data ? operationJobOutcome(data as OperationJob) : null;
    if (!outcome) return false;
    const folder = (data as OperationJob).payload?.project_relative_path;
    const name = typeof folder === "string" ? folder.split("/").at(-1) : "촬영 폴더";
    return saveJobResult(db, message, job, outcome.state,
      outcome.state === "done" ? `${name}: ${job.label} 완료. ${outcome.text}` : `${name}: ${job.label}을(를) 끝내지 못했어요. ${outcome.text}`);
  }
  const { data, error } = await db.from("photo_storage_projects").select("*").eq("id", job.id).maybeSingle();
  if (error) throw error;
  if (!data) return false;
  const project = data as ProjectRow;
  const progress = bridgeProjectProgress({ task: job.task, label: job.label }, project);
  if (progress.state === "running") return false;
  const name = project.project_name || "촬영 폴더";
  const text = progress.state === "done" ? `${name}: ${progress.text}` : `${name}: ${job.label}을(를) 끝내지 못했어요. ${progress.text}`;
  // 실패 뒤 다시 돌린 작업은 새 작업 id를 갖는다. 그래서 다시 실패하면 그 이유도 남는다.
  const failedJob = progress.state === "error" ? `:${project.classify_job_id ?? project.copy_job_id ?? project.merge_job_id ?? project.status}` : "";
  return saveJobResult(db, message, job, `${progress.state}${failedJob}`, text);
}

/** 끝난 작업을 시작한 대화를 찾아 결과를 한 번 남긴다. 채팅에서 시작하지 않은 작업은 건너뛴다. */
export async function recordPhotoJobResult(db: SupabaseClient, trackedId: string): Promise<boolean> {
  const { data, error } = await db.from("olivia_chat_messages").select(TRACKING_COLUMNS)
    .contains("metadata", { trackedPhotoJobs: [{ id: trackedId }] })
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw error;
  const message = data as TrackingMessage | null;
  const job = message?.metadata?.trackedPhotoJobs?.find(({ id }) => id === trackedId);
  return message && job ? reportTrackedJob(db, message, job) : false;
}

/** 작업 보고가 빠졌더라도 최근 사흘 안에 시작한 작업의 결과는 놓치지 않는다. */
export async function reconcilePhotoJobResults(db: SupabaseClient, ownerId: string, now = Date.now()): Promise<number> {
  const { data, error } = await db.from("olivia_chat_messages").select(TRACKING_COLUMNS)
    .eq("owner_id", ownerId)
    .not("metadata->trackedPhotoJobs", "is", null)
    .gte("created_at", new Date(now - 3 * 24 * 60 * 60_000).toISOString())
    .order("created_at", { ascending: false }).limit(30);
  if (error) throw error;
  const seen = new Set<string>();
  let recorded = 0;
  for (const message of (data ?? []) as TrackingMessage[]) {
    for (const job of message.metadata?.trackedPhotoJobs ?? []) {
      // 같은 촬영 건을 여러 번 시작했다면 가장 최근 요청만 현재 상태와 맞는다.
      if (seen.has(job.id)) continue;
      seen.add(job.id);
      if (await reportTrackedJob(db, message, job)) recorded += 1;
    }
  }
  return recorded;
}
