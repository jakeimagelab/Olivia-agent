import { NextRequest } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { isAdminSession } from "@/lib/passkey";
import { getConfiguredWorkerId, isKnownWorkerId } from "@/lib/remoteWorkerAuth";
import {
  canRunOnNonPrimaryWorker,
  isRemoteJobUuid,
  normalizeRemoteJobAction,
} from "@/lib/remote-jobs/requestValidation";
import { normalizeRemoteJobRequestPayload } from "@/lib/remote-jobs/requestPayload";
import { BRIDGE_RAW_CHECKED_ACTION } from "@/lib/selectMatch/bridgeRawCopyTypes";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function isInternalRequest(request: NextRequest): boolean {
  const expected = process.env.INTERNAL_API_KEY;
  if (!expected) return false;

  return request.headers.get("x-internal-key") === expected;
}

function isAuthorized(request: NextRequest): boolean {
  return isAdminSession(request) || isInternalRequest(request);
}

export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return Response.json(
      { ok: false, error: "관리자 로그인이 필요합니다." },
      { status: 401 }
    );
  }

  const body = await request.json().catch(() => ({}));

  const action = normalizeRemoteJobAction(body.action);

  if (!action) {
    return Response.json(
      { ok: false, error: "지원하지 않는 작업입니다." },
      { status: 400 }
    );
  }

  const requestedPayload =
    body.payload &&
    typeof body.payload === "object" &&
    !Array.isArray(body.payload)
      ? body.payload
      : {};

  let payload: Record<string, unknown>;
  try {
    payload = normalizeRemoteJobRequestPayload(action, requestedPayload);
  } catch (error) {
    return Response.json({
      ok: false,
      error: error instanceof Error ? error.message : "올바르지 않은 원격 작업 요청입니다.",
    }, { status: 400 });
  }

  const targetWorker =
    typeof body.target_worker === "string" &&
    body.target_worker.trim()
      ? body.target_worker.trim()
      : getConfiguredWorkerId();
  if (!isKnownWorkerId(targetWorker)) {
    return Response.json({ ok: false, error: "등록되지 않은 Worker입니다." }, { status: 400 });
  }
  if (targetWorker !== getConfiguredWorkerId() && !canRunOnNonPrimaryWorker(action, payload)) {
    return Response.json({ ok: false, error: "선택한 Worker에서는 이 작업을 실행할 수 없습니다." }, { status: 400 });
  }

  try {
    const supabase = getSupabaseAdmin();

    if (action === BRIDGE_RAW_CHECKED_ACTION && payload.mode === "open") {
      const { data: transfer, error: lookupError } = await supabase.from("remote_jobs")
        .select("payload,result")
        .eq("id", payload.copyJobId)
        .eq("action", BRIDGE_RAW_CHECKED_ACTION)
        .eq("target_worker", targetWorker)
        .eq("status", "COMPLETED")
        .maybeSingle();
      if (lookupError) throw lookupError;
      const mode = transfer?.payload?.mode;
      if (!transfer || (mode !== "copy" && mode !== "move") || transfer.payload.sourceKind !== payload.sourceKind || typeof transfer.result?.outputDir !== "string") {
        return Response.json({ ok: false, error: "완료된 RAW 작업의 결과 폴더를 확인하지 못했습니다." }, { status: 409 });
      }
      payload = { mode: "open", outputDir: transfer.result.outputDir, sourceKind: payload.sourceKind };
    }

    const { data, error } = await supabase
      .from("remote_jobs")
      .insert({
        action,
        payload,
        target_worker: targetWorker,
        status: "QUEUED",
      })
      .select(
        "id,action,payload,target_worker,status,created_at"
      )
      .single();

    if (error) throw error;

    return Response.json({
      ok: true,
      job: data,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "작업 생성 실패";

    console.error("[remote-jobs POST]", error);

    return Response.json(
      { ok: false, error: message },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return Response.json(
      { ok: false, error: "관리자 로그인이 필요합니다." },
      { status: 401 }
    );
  }

  try {
    const supabase = getSupabaseAdmin();
    const jobId = request.nextUrl.searchParams.get("id")?.trim() || "";

    if (jobId) {
      if (!isRemoteJobUuid(jobId)) {
        return Response.json(
          { ok: false, error: "올바르지 않은 작업 ID입니다." },
          { status: 400 }
        );
      }

      const { data, error } = await supabase
        .from("remote_jobs")
        .select(
          "id,action,target_worker,status,result,progress,message,error,cancel_requested_at,created_at,started_at,completed_at"
        )
        .eq("id", jobId)
        .maybeSingle();

      if (error) throw error;

      if (!data) {
        return Response.json(
          { ok: false, error: "작업을 찾을 수 없습니다." },
          { status: 404 }
        );
      }

      return Response.json({
        ok: true,
        job: data,
      });
    }

    const { data, error } = await supabase
      .from("remote_jobs")
      .select(
        "id,action,payload,target_worker,status,progress,message,error,cancel_requested_at,created_at,started_at,completed_at"
      )
      .order("created_at", { ascending: false })
      .limit(30);

    if (error) throw error;

    return Response.json({
      ok: true,
      jobs: data ?? [],
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "작업 조회 실패";

    return Response.json(
      { ok: false, error: message },
      { status: 500 }
    );
  }
}

/**
 * QUEUED 작업은 즉시 취소하고, 이미 RUNNING이면 Worker가 현재 안전 단위를 마친 뒤
 * 중단하도록 취소 요청만 기록한다. 원본 스토리지는 이 API가 직접 만지지 않는다.
 */
export async function DELETE(request: NextRequest) {
  if (!isAuthorized(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });

  const jobId = request.nextUrl.searchParams.get("id")?.trim() || "";
  if (!isRemoteJobUuid(jobId)) return Response.json({ ok: false, error: "올바른 작업 ID가 아닙니다." }, { status: 400 });

  try {
    const supabase = getSupabaseAdmin();
    const now = new Date().toISOString();
    const select = "id,action,target_worker,status,result,progress,message,error,cancel_requested_at,created_at,started_at,completed_at";

    const { data: queued, error: queuedError } = await supabase
      .from("remote_jobs")
      .update({ status: "CANCELED", message: "사용자가 작업을 취소했습니다.", completed_at: now, updated_at: now, cancel_requested_at: now })
      .eq("id", jobId)
      .eq("status", "QUEUED")
      .select(select)
      .maybeSingle();
    if (queuedError) throw queuedError;
    if (queued) return Response.json({ ok: true, job: queued });

    const { data: running, error: runningError } = await supabase
      .from("remote_jobs")
      .update({ cancel_requested_at: now, message: "취소 요청됨 — 현재 파일 작업을 안전하게 멈추는 중입니다.", updated_at: now })
      .eq("id", jobId)
      .eq("status", "RUNNING")
      .select(select)
      .maybeSingle();
    if (runningError) throw runningError;
    if (running) return Response.json({ ok: true, job: running });

    const { data: existing, error: existingError } = await supabase
      .from("remote_jobs")
      .select(select)
      .eq("id", jobId)
      .maybeSingle();
    if (existingError) throw existingError;
    if (!existing) return Response.json({ ok: false, error: "작업을 찾을 수 없습니다." }, { status: 404 });
    return Response.json({ ok: false, error: "이미 끝난 작업은 취소할 수 없습니다.", job: existing }, { status: 409 });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : "작업 취소 요청에 실패했습니다." }, { status: 500 });
  }
}
