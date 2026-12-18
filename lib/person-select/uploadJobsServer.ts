import { getSupabaseAdmin } from "@/lib/supabase";
import { readAllPersonSelectRows } from "./paging";
import { uploadJobStatusFromCounts, type PersonSelectUploadJobStatus } from "./uploadQueue";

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
    const preserved = job.status === "canceled" ? "canceled" : options?.keepStatus ?? (job.status === "paused" ? "paused" : null);
    const status = preserved ?? uploadJobStatusFromCounts({ total: Number(job.total_count), ...counts });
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
