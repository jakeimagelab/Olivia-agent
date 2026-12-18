import { NextRequest } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { readAllPersonSelectRows } from "@/lib/person-select/paging";
import { createDirectUploadTargets } from "@/lib/person-select/server/directOriginalUpload";
import { checkpointPersonSelectUpload, refreshPersonSelectUploadJob } from "@/lib/person-select/uploadJobsServer";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

async function ownedJob(eventId: string, jobId: string) {
  const { data } = await getSupabaseAdmin().from("person_select_upload_jobs").select("*").eq("id", jobId).eq("event_id", eventId).maybeSingle();
  return data;
}

export async function GET(request: NextRequest, context: { params: Promise<{ eventId: string; jobId: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { eventId, jobId } = await context.params;
  const job = await ownedJob(eventId, jobId);
  if (!job) return Response.json({ ok: false, error: "업로드 작업을 찾을 수 없습니다." }, { status: 404 });
  try {
    const db = getSupabaseAdmin();
    const files = await readAllPersonSelectRows((from, to) => db.from("person_select_upload_job_files")
      .select("relative_path,file_name,file_size,last_modified,idempotency_key,status,attempts,image_id,error,updated_at")
      .eq("job_id", jobId).order("id").range(from, to));
    return Response.json({ ok: true, job, files });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : "업로드 목록을 읽지 못했습니다." }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest, context: { params: Promise<{ eventId: string; jobId: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { eventId, jobId } = await context.params;
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const action = body.action;
  if (action === "file_uploading" || action === "file_failed") {
    const relativePath = typeof body.relativePath === "string" ? body.relativePath.normalize("NFC") : "";
    if (!relativePath) return Response.json({ ok: false, error: "파일 경로가 필요합니다." }, { status: 400 });
    const status = action === "file_uploading" ? "uploading" : "failed";
    try {
      const result = await checkpointPersonSelectUpload({
        eventId, jobId, relativePath, status, attempts: Math.max(1, Math.trunc(Number(body.attempts) || 1)),
        error: status === "failed" ? String(body.error || "업로드 실패").slice(0, 1000) : null,
      });
      const targets = body.direct === true && status === "uploading" && result.fileId &&
        result.fileStatus === "uploading" && result.job.status === "uploading"
        ? await createDirectUploadTargets(result.job.event_id, result.fileId).catch(() => null) : null;
      return Response.json({ ok: true, job: result.job, targets, alreadyUploaded: result.fileStatus === "completed" });
    } catch {
      return Response.json({ ok: false, error: "업로드 상태를 저장하지 못했습니다." }, { status: 500 });
    }
  }
  const job = await ownedJob(eventId, jobId);
  if (!job) return Response.json({ ok: false, error: "업로드 작업을 찾을 수 없습니다." }, { status: 404 });
  const db = getSupabaseAdmin();
  const now = new Date().toISOString();
  if (action === "cancel") {
    // Close the job first so later file uploads are rejected while existing writes finish.
    const { data: canceled, error: cancelError } = await db.from("person_select_upload_jobs")
      .update({ status: "canceled", completed_at: now, needs_file_reselection: false, updated_at: now })
      .eq("id", jobId).eq("event_id", eventId).not("status", "in", "(completed,canceled)").select("id").maybeSingle();
    if (cancelError) return Response.json({ ok: false, error: cancelError.message }, { status: 500 });
    if (!canceled) {
      const current = await ownedJob(eventId, jobId);
      if (!current) return Response.json({ ok: false, error: "업로드 작업을 찾을 수 없습니다." }, { status: 404 });
      if (current.status !== "canceled") return Response.json({ ok: true, job: current });
    }
    const { error } = await db.from("person_select_upload_job_files").update({ status: "canceled", updated_at: now })
      .eq("job_id", jobId).in("status", ["pending", "uploading", "failed"]);
    if (error) return Response.json({ ok: false, error: error.message }, { status: 500 });
    const data = await refreshPersonSelectUploadJob(jobId);
    return Response.json({ ok: true, job: data });
  }
  if (action === "pause") {
    if (job.status === "canceled") return Response.json({ ok: true, job });
    const { data, error } = await db.from("person_select_upload_jobs").update({ status: "paused", updated_at: now })
      .eq("id", jobId).in("status", ["queued", "uploading"]).select("id").maybeSingle();
    if (error) return Response.json({ ok: false, error: error.message }, { status: 500 });
    if (!data) return Response.json({ ok: true, job: await ownedJob(eventId, jobId) });
    const { error: resetError } = await db.from("person_select_upload_job_files").update({ status: "pending", updated_at: now })
      .eq("job_id", jobId).eq("status", "uploading");
    if (resetError) return Response.json({ ok: false, error: resetError.message }, { status: 500 });
    return Response.json({ ok: true, job: await refreshPersonSelectUploadJob(jobId) });
  }
  if (action === "resume" || action === "retry_failed") {
    if (job.status === "canceled") return Response.json({ ok: true, job });
    if (action === "retry_failed") await db.from("person_select_upload_job_files").update({ status: "pending", error: null, updated_at: now }).eq("job_id", jobId).eq("status", "failed");
    const data = await refreshPersonSelectUploadJob(jobId, { keepStatus: "queued" });
    return Response.json({ ok: true, job: data });
  }
  return Response.json({ ok: false, error: "지원하지 않는 작업입니다." }, { status: 400 });
}
