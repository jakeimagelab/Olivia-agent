import { NextRequest } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import {
  authorizeWorker,
} from "@/lib/remoteWorkerAuth";
import { parseRemoteJobProgress } from "@/lib/remote-jobs/progress";
import { syncPhotoMergeProject } from "@/lib/photo-storage/mergeSync";
import { syncPhotoStageProject } from "@/lib/photo-storage/copySync";
import { syncPhotoClassificationProject } from "@/lib/photo-storage/classificationSync";
import { applyPhotoResultCheck } from "@/lib/olivia/photoResultCheck";
import { NAS_RECONNECT_ACTION, PHOTO_CHECK_RESULTS_ACTION } from "@/lib/remote-jobs/internalActions";
import { reportNasReconnectToChat } from "@/lib/olivia/nasRecovery";
import { recordPhotoJobResult } from "@/lib/olivia/photoJobResults";
import { syncRawMatchWorkflow } from "@/lib/photo-storage/shootingProgress";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RemoteJobRecord = {
  id: string;
  status: string;
  action: string;
  payload: Record<string, unknown> | null;
};

const PHOTO_LIFECYCLE_ACTIONS = new Set([
  "PHOTO_PREPARE_SOURCE",
  "PHOTO_STAGE_JPG",
  "PHOTO_CLASSIFY_WORK",
]);
const PHOTO_WORKFLOW_ACTIONS = new Set([...PHOTO_LIFECYCLE_ACTIONS, "PHOTO_RAW_MATCH"]);

async function syncPhotoWorkflow(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  data: RemoteJobRecord,
  input: {
    status: "RUNNING" | "COMPLETED" | "FAILED";
    progress: ReturnType<typeof parseRemoteJobProgress>;
    result?: unknown;
    error?: string | null;
    message?: string | null;
  },
): Promise<void> {
  if (data.action === "PHOTO_RAW_MATCH") {
    const projectId = typeof data.payload?.project_id === "string" ? data.payload.project_id : "";
    if (projectId) await syncRawMatchWorkflow(supabase, { projectId, jobStatus: input.status });
    return;
  }
  await syncPhotoLifecycle(supabase, data, input);
}

async function syncPhotoLifecycle(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  data: RemoteJobRecord,
  input: {
    status: "RUNNING" | "COMPLETED" | "FAILED";
    progress: ReturnType<typeof parseRemoteJobProgress>;
    result?: unknown;
    error?: string | null;
    message?: string | null;
  },
): Promise<void> {
  const payload = data.payload && typeof data.payload === "object" && !Array.isArray(data.payload)
    ? data.payload
    : {};
  const common = {
    jobId: data.id,
    jobStatus: input.status,
    payload,
    progress: input.progress,
    result: input.result,
    error: input.error,
    message: input.message,
  };

  if (data.action === "PHOTO_PREPARE_SOURCE") {
    await syncPhotoMergeProject(supabase, common);
  } else if (data.action === "PHOTO_STAGE_JPG") {
    await syncPhotoStageProject(supabase, common);
  } else if (data.action === "PHOTO_CLASSIFY_WORK") {
    await syncPhotoClassificationProject(supabase, common);
  }
}

export async function POST(request: NextRequest) {
  const workerId = authorizeWorker(request);
  if (!workerId) {
    return Response.json(
      { ok: false, error: "Unauthorized worker" },
      { status: 401 }
    );
  }

  const body = await request.json().catch(() => ({}));

  const jobId =
    typeof body.job_id === "string" ? body.job_id.trim() : "";

  const status =
    typeof body.status === "string"
      ? body.status.trim().toUpperCase()
      : "";

  if (!jobId) {
    return Response.json(
      { ok: false, error: "job_id is required" },
      { status: 400 }
    );
  }

  if (!["RUNNING", "COMPLETED", "FAILED", "CANCELED"].includes(status)) {
    return Response.json(
      { ok: false, error: "Invalid status" },
      { status: 400 }
    );
  }

  let progress = null;
  try {
    progress = parseRemoteJobProgress(body.progress);
  } catch (error) {
    return Response.json(
      { ok: false, error: error instanceof Error ? error.message : "Invalid progress" },
      { status: 400 }
    );
  }

  if (status === "RUNNING" && !progress && typeof body.message !== "string") {
    return Response.json(
      { ok: false, error: "RUNNING report에는 progress 또는 message가 필요합니다." },
      { status: 400 }
    );
  }

  try {
    const supabase = getSupabaseAdmin();

    const now = new Date().toISOString();
    const updateData: Record<string, unknown> = {
      status,
      updated_at: now,
      ...(status === "RUNNING" ? {} : { completed_at: now }),
    };

    if (typeof body.message === "string") {
      updateData.message = body.message;
    }

    if (body.result !== undefined) {
      updateData.result = body.result;
    }

    if (progress) updateData.progress = progress;

    if (status === "FAILED" && typeof body.error === "string") {
      updateData.error = body.error;
    }

    // Terminal photo reports must synchronize the project while the remote job
    // is still RUNNING. The recovery claim RPC excludes active jobs, so this
    // ordering closes the window where a stale CLASSIFY_QUEUED project could be
    // claimed again between the job completion and project completion writes.
    let lifecycleSyncedBeforeTerminalUpdate = false;
    if (status !== "RUNNING") {
      const { data: runningJob, error: runningJobError } = await supabase
        .from("remote_jobs")
        .select("id,status,action,payload")
        .eq("id", jobId)
        .eq("target_worker", workerId)
        .eq("status", "RUNNING")
        .maybeSingle();
      if (runningJobError) throw runningJobError;
      if (!runningJob) {
        return Response.json(
          { ok: false, error: "Running job not found" },
          { status: 404 }
        );
      }
      if (PHOTO_WORKFLOW_ACTIONS.has(runningJob.action) && status !== "CANCELED") {
        await syncPhotoWorkflow(supabase, runningJob as RemoteJobRecord, {
          status: status as "COMPLETED" | "FAILED",
          progress,
          result: body.result,
          error: typeof body.error === "string" ? body.error : null,
          message: typeof body.message === "string" ? body.message : null,
        });
        lifecycleSyncedBeforeTerminalUpdate = true;
      }
    }

    const { data, error } = await supabase
      .from("remote_jobs")
      .update(updateData)
      .eq("id", jobId)
      .eq("target_worker", workerId)
      .eq("status", "RUNNING")
        .select("id,status,action,payload")
      .maybeSingle();

    if (error) throw error;

    if (!data) {
      return Response.json(
        { ok: false, error: "Running job not found" },
        { status: 404 }
      );
    }

    if (PHOTO_WORKFLOW_ACTIONS.has(data.action) && !lifecycleSyncedBeforeTerminalUpdate && status !== "CANCELED") {
      try {
        await syncPhotoWorkflow(supabase, data as RemoteJobRecord, {
          status: status as "RUNNING" | "COMPLETED" | "FAILED",
          progress,
          result: body.result,
          error: typeof body.error === "string" ? body.error : null,
          message: typeof body.message === "string" ? body.message : null,
        });
      } catch (projectError) {
        // RUNNING progress remains observational: a transient project sync
        // failure must not prevent the worker from continuing its active job.
        console.warn("[worker/report photo project sync]", projectError instanceof Error ? projectError.message : projectError);
      }
    }

    if (data.action === PHOTO_CHECK_RESULTS_ACTION && status === "COMPLETED") {
      // 정리하지 못해도 폴더는 확인 목록에 그대로 남고, 다음 확인에서 다시 본다.
      await applyPhotoResultCheck(supabase, data, body.result).catch((checkError) => { console.error("[worker/report photo result check]", checkError); });
    }

    if (data.action === NAS_RECONNECT_ACTION && status !== "RUNNING") {
      await reportNasReconnectToChat(supabase, data, { result: body.result, error: typeof body.error === "string" ? body.error : null })
        .catch((chatError) => { console.error("[worker/report nas reconnect]", chatError); });
    }

    // 채팅에서 시작한 사진 작업이면 같은 대화에 결과를 남긴다. 분류·JPG정리는 프로젝트, 나머지는 작업 id로 찾는다.
    if (status !== "RUNNING" && typeof data.action === "string" && data.action.startsWith("PHOTO_") && data.action !== PHOTO_CHECK_RESULTS_ACTION) {
      const trackedId = PHOTO_LIFECYCLE_ACTIONS.has(data.action) ? data.payload?.project_id : data.id;
      try {
        if (typeof trackedId === "string") await recordPhotoJobResult(supabase, trackedId);
      } catch (resultError) {
        // 채팅 기록은 홈의 10분 확인에서 다시 남긴다. 작업 완료 보고 자체를 실패시키지 않는다.
        console.warn("[worker/report chat result]", resultError instanceof Error ? resultError.message : resultError);
      }
    }

    // NAS 연결은 워커가 실제로 확인해 보낸 값만 믿는다. 폴더 목록 성공은 내장 SSD일 수도 있다.
    const nasConnected = typeof body.nas_connected === "boolean" ? body.nas_connected : undefined;
    const { error: heartbeatError } = await supabase
      .from("remote_workers")
      .upsert({
        worker_id: workerId,
        last_seen_at: now,
        worker_status: status === "RUNNING" ? "busy" : "idle",
        updated_at: now,
        ...(nasConnected === undefined ? {} : { nas_connected: nasConnected }),
      }, { onConflict: "worker_id" });
    if (heartbeatError) console.warn("[worker/report heartbeat]", heartbeatError.message);

    return Response.json({
      ok: true,
      job_id: data.id,
      status: data.status,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Remote job report failed";

    console.error("[worker/report]", error);

    return Response.json(
      { ok: false, error: message },
      { status: 500 }
    );
  }
}
