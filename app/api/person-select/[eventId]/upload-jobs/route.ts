import { NextRequest } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { deriveLocalImportRecord, type PersonSelectImportLayout } from "@/lib/person-select/localImport";
import { readAllPersonSelectRows } from "@/lib/person-select/paging";
import { refreshPersonSelectUploadJob, tryPersonSelectUploadRpc } from "@/lib/person-select/uploadJobsServer";
import { uploadFileIdempotencyKey, type UploadManifestFile } from "@/lib/person-select/uploadQueue";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

function readLayout(value: unknown): PersonSelectImportLayout | null {
  return value === "school" || value === "person-folders" || value === "project" ? value : null;
}

function readFiles(value: unknown, layout: PersonSelectImportLayout) {
  if (!Array.isArray(value) || !value.length) throw new Error("업로드할 사진 목록이 없습니다.");
  const files: UploadManifestFile[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const row = raw && typeof raw === "object" ? raw as Record<string, unknown> : null;
    const relativePath = typeof row?.relativePath === "string" ? row.relativePath.normalize("NFC") : "";
    const fileName = typeof row?.fileName === "string" ? row.fileName.normalize("NFC") : "";
    const size = Number(row?.size);
    const lastModified = Number(row?.lastModified);
    const derived = deriveLocalImportRecord(layout, relativePath);
    if (!derived || derived.fileName !== fileName || !Number.isFinite(size) || size < 0 || !Number.isFinite(lastModified) || lastModified < 0) throw new Error(`올바르지 않은 파일입니다: ${relativePath || fileName || "빈 경로"}`);
    if (seen.has(derived.relativePath)) continue;
    seen.add(derived.relativePath);
    files.push({ relativePath: derived.relativePath, fileName, size, lastModified, idempotencyKey: uploadFileIdempotencyKey({ relativePath: derived.relativePath, size, lastModified }) });
  }
  return files;
}

export async function GET(request: NextRequest, context: { params: Promise<{ eventId: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { eventId } = await context.params;
  const limit = Math.min(30, Math.max(1, Number(request.nextUrl.searchParams.get("limit")) || 10));
  const { data, error } = await getSupabaseAdmin().from("person_select_upload_jobs").select("*").eq("event_id", eventId).order("created_at", { ascending: false }).limit(limit);
  if (error) return Response.json({ ok: false, error: error.message }, { status: 500 });
  return Response.json({ ok: true, jobs: data ?? [] });
}

export async function POST(request: NextRequest, context: { params: Promise<{ eventId: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { eventId } = await context.params;
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const layout = readLayout(body?.layout);
  if (!layout) return Response.json({ ok: false, error: "사진 폴더 방식을 확인해 주세요." }, { status: 400 });
  let files: UploadManifestFile[];
  try { files = readFiles(body?.files, layout); }
  catch (error) { return Response.json({ ok: false, error: error instanceof Error ? error.message : "파일 목록을 확인해 주세요." }, { status: 400 }); }

  const total = Number(body?.totalCount ?? files.length);
  if (!Number.isInteger(total) || total < files.length || total > 2_147_483_647) {
    return Response.json({ ok: false, error: "사진 수를 확인해 주세요." }, { status: 400 });
  }
  const db = getSupabaseAdmin();
  if (files.length <= 1000) {
    const rpc = await tryPersonSelectUploadRpc(db, "register_person_select_upload_batch", {
      p_event_id: eventId, p_job_id: typeof body?.jobId === "string" ? body.jobId : null,
      p_layout: layout, p_source_name: typeof body?.sourceName === "string" ? body.sourceName.slice(0, 500) : "로컬 폴더",
      p_total: total, p_files: files,
    });
    if (rpc && !rpc.error) return Response.json({ ok: true, ...rpc.data, streaming: true }, { status: 201 });
    const error = rpc?.error;
    // During a rolling deployment, never replay a transaction with an unknown outcome.
    if (error?.code === "23505") return Response.json({ ok: false, error: "이미 등록된 업로드입니다. 같은 폴더를 다시 선택해 주세요." }, { status: 409 });
    if (error?.code === "P0002" || error?.code === "22023") return Response.json({ ok: false, error: "프로젝트와 업로드 목록을 확인해 주세요." }, { status: 409 });
    if (error) return Response.json({ ok: false, error: "업로드 목록을 등록하지 못했습니다." }, { status: 500 });
  }
  const [{ data: event }, existingImages, { data: activeJob }] = await Promise.all([
    db.from("person_select_events").select("id,title").eq("id", eventId).maybeSingle(),
    readAllPersonSelectRows((from, to) => db.from("person_select_images").select("id,source_rel_path").eq("event_id", eventId).order("id").range(from, to)),
    db.from("person_select_upload_jobs").select("*").eq("event_id", eventId).in("status", ["queued", "uploading", "paused"]).order("created_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (!event) return Response.json({ ok: false, error: "프로젝트를 찾을 수 없습니다." }, { status: 404 });
  const appending = typeof body?.jobId === "string";
  if (appending && (!activeJob || activeJob.id !== body?.jobId || activeJob.layout !== layout || activeJob.total_count !== total || activeJob.started_at)) {
    return Response.json({ ok: false, error: "같은 원본 폴더의 업로드 목록을 확인해 주세요." }, { status: 409 });
  }
  if (!appending && activeJob) return Response.json({ ok: false, error: "이 프로젝트에서 이미 진행 중인 업로드가 있습니다. 같은 폴더를 다시 선택해 이어서 진행해 주세요.", job: activeJob }, { status: 409 });
  const imagesByPath = new Map(existingImages.map((image) => [String(image.source_rel_path), String(image.id)]));
  const completed = files.filter((file) => imagesByPath.has(file.relativePath)).length;
  const now = new Date().toISOString();
  let job = activeJob;
  let registered = 0;
  if (job) {
    const { count, error } = await db.from("person_select_upload_job_files")
      .select("id", { head: true, count: "exact" }).eq("job_id", job.id);
    if (error || count === null || count + files.length > total) {
      return Response.json({ ok: false, error: "업로드 목록의 장수가 맞지 않습니다." }, { status: 409 });
    }
    registered = count;
  } else {
    const { data, error } = await db.from("person_select_upload_jobs").insert({
      event_id: eventId, project_title: event.title,
      source_name: typeof body?.sourceName === "string" ? body.sourceName.slice(0, 500) : "로컬 폴더",
      layout, status: completed === total ? "completed" : "queued",
      total_count: total, success_count: completed, pending_count: total - completed,
      needs_file_reselection: false, completed_at: completed === total ? now : null,
    }).select("*").single();
    if (error || !data) return Response.json({ ok: false, error: error?.message || "업로드 작업을 만들지 못했습니다." }, { status: 500 });
    job = data;
  }

  for (let offset = 0; offset < files.length; offset += 500) {
    const rows = files.slice(offset, offset + 500).map((file) => ({
      job_id: job.id,
      event_id: eventId,
      relative_path: file.relativePath,
      file_name: file.fileName,
      file_size: file.size,
      last_modified: file.lastModified,
      idempotency_key: file.idempotencyKey,
      status: imagesByPath.has(file.relativePath) ? "completed" : "pending",
      image_id: imagesByPath.get(file.relativePath) ?? null,
      completed_at: imagesByPath.has(file.relativePath) ? now : null,
    }));
    const { error } = await db.from("person_select_upload_job_files").insert(rows);
    if (error) {
      await db.from("person_select_upload_jobs").update({ status: "failed", error: error.message, completed_at: now, updated_at: now }).eq("id", job.id);
      return Response.json({ ok: false, error: error.message }, { status: 500 });
    }
  }
  if (appending && registered + files.length === total) {
    const refreshed = await refreshPersonSelectUploadJob(job.id);
    if (!refreshed || refreshed.status === "canceled") return Response.json({ ok: false, error: "업로드가 취소되었습니다." }, { status: 409 });
    job = refreshed;
  }
  const completedPaths = files.filter((file) => imagesByPath.has(file.relativePath)).map((file) => file.relativePath);
  return Response.json({ ok: true, job, completedPaths }, { status: 201 });
}
