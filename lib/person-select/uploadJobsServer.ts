import { getSupabaseAdmin } from "@/lib/supabase";
import { readAllPersonSelectRows } from "./paging";
import { uploadJobStatusFromCounts, type PersonSelectUploadJob, type PersonSelectUploadJobStatus } from "./uploadQueue";

export async function refreshPersonSelectUploadJob(jobId: string, options?: { keepStatus?: PersonSelectUploadJobStatus | null; error?: string | null }) {
  const db = getSupabaseAdmin();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { data: job, error: jobError } = await db.from("person_select_upload_jobs")
      .select("status,total_count,started_at,completed_at,updated_at").eq("id", jobId).maybeSingle();
    if (jobError) throw new Error(jobError.message);
    if (!job) return null;
    const files = await readAllPersonSelectRows((from, to) => db.from("person_select_upload_job_files")
      .select("status").eq("job_id", jobId).order("id").range(from, to));
    const counts = { completed: 0, failed: 0, pending: 0, active: 0 };
    for (const file of files ?? []) {
      if (file.status === "completed") counts.completed += 1;
      else if (file.status === "failed") counts.failed += 1;
      else if (file.status === "uploading") counts.active += 1;
      else if (file.status === "pending") counts.pending += 1;
    }
    // A pause or reload can occur while the client is still appending batches.
    if (job.status !== "canceled") counts.pending += Math.max(0, Number(job.total_count) - files.length);
    const preserved = job.status === "canceled" ? "canceled" : options?.keepStatus ?? (job.status === "paused" ? "paused" : null);
    const status = preserved !== "canceled" && counts.completed === Number(job.total_count) && counts.completed > 0
      ? "completed" : preserved ?? uploadJobStatusFromCounts({ total: Number(job.total_count), ...counts });
    const terminal = status === "completed" || status === "partial_failed" || status === "failed" || status === "canceled";
    const now = new Date(Math.max(Date.now(), Date.parse(job.updated_at) + 1)).toISOString();
    // A file checkpoint may overlap cancellation or another file completing.
    const { data, error } = await db.from("person_select_upload_jobs").update({
      status,
      success_count: counts.completed,
      failed_count: counts.failed,
      pending_count: counts.pending,
      active_count: counts.active,
      started_at: job.started_at ?? (counts.active > 0 || counts.completed > 0 || counts.failed > 0 ? now : null),
      completed_at: terminal ? job.completed_at ?? now : null,
      needs_file_reselection: !terminal && counts.active === 0 && counts.pending > 0,
      error: status === "canceled" ? null : options?.error ?? null,
      updated_at: now,
    }).eq("id", jobId).eq("status", job.status).eq("updated_at", job.updated_at).select("*").maybeSingle();
    if (error) throw new Error(error.message);
    if (data) return data;
  }
  throw new Error("업로드 상태를 갱신하지 못했습니다. 다시 시도해 주세요.");
}

type Checkpoint = {
  eventId: string;
  jobId: string;
  relativePath: string;
} & (
  | { status: "completed"; imageId: string }
  | { status: "uploading" | "failed"; attempts: number; error: string | null }
);

type CheckpointResult = { job: PersonSelectUploadJob; fileId?: string; fileStatus?: string };

export async function checkpointPersonSelectUpload(input: Checkpoint): Promise<CheckpointResult> {
  const { jobId, eventId, relativePath, status } = input;
  const db = getSupabaseAdmin();
  const { data, error } = await db.rpc("checkpoint_person_select_upload", {
    p_job_id: jobId, p_event_id: eventId, p_path: relativePath, p_status: status,
    p_attempts: input.status === "completed" ? null : input.attempts,
    p_error: input.status === "completed" ? null : input.error,
    p_image_id: input.status === "completed" ? input.imageId : null,
  });
  if (!error) return data as CheckpointResult;
  if (error.code !== "PGRST202") throw new Error("사진 업로드 상태를 저장하지 못했습니다.");

  // Compatibility with instances still awaiting the database migration.
  const { data: owned } = await db.from("person_select_upload_jobs").select("*")
    .eq("id", jobId).eq("event_id", eventId).maybeSingle();
  if (!owned) throw new Error("업로드 작업을 찾을 수 없습니다.");
  if (owned.status === "canceled" || (owned.status === "paused" && status !== "completed")) {
    return { job: owned as PersonSelectUploadJob };
  }
  const now = new Date().toISOString();
  const update = {
    status, updated_at: now,
    ...(status === "uploading" ? { started_at: now } : { completed_at: now }),
    ...(input.status === "completed" ? { image_id: input.imageId, error: null } : { attempts: input.attempts, error: input.error }),
  };
  const { error: writeError } = await db.from("person_select_upload_job_files").update(update)
    .eq("job_id", jobId).eq("event_id", eventId).eq("relative_path", relativePath)
    .in("status", status === "completed" ? ["pending", "uploading", "failed"] :
      status === "uploading" ? ["pending", "failed"] : ["uploading", "pending"]);
  if (writeError) throw new Error(writeError.message);
  const job = await refreshPersonSelectUploadJob(jobId, { error: update.error });
  if (!job) throw new Error("업로드 작업을 찾을 수 없습니다.");
  return { job: job as PersonSelectUploadJob };
}
