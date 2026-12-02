import type { NextRequest } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { normalizeGalleryImportPayload } from "@/lib/remote-jobs/personSelectRequestPayload";
import { getConfiguredWorkerId } from "@/lib/remoteWorkerAuth";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

function safeSourcePath(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) throw new Error("보정본 폴더를 선택해 주세요.");
  const next = value.trim();
  if (next.split(/[\\/]/u).some((segment) => segment === "..")) throw new Error("허용 루트 밖의 경로는 사용할 수 없습니다.");
  return next;
}

export async function POST(request: NextRequest, context: { params: Promise<{ eventId: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { eventId } = await context.params;
  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  let sourceRelativePath: string;
  try { sourceRelativePath = safeSourcePath(body.sourcePath ?? body.source_relative_path); }
  catch (error) { return Response.json({ ok: false, error: error instanceof Error ? error.message : "보정본 폴더를 확인해 주세요." }, { status: 400 }); }
  const db = getSupabaseAdmin();
  const { data: event } = await db.from("person_select_events").select("*").eq("id", eventId).maybeSingle();
  if (!event) return Response.json({ ok: false, error: "프로젝트를 찾을 수 없습니다." }, { status: 404 });
  const gallery = event.delivery_mode === "gallery";
  const action = gallery ? "PERSON_SELECT_GALLERY_IMPORT" : "PERSON_SELECT_DELIVERY_IMPORT";
  let payload: Record<string, unknown> = { event_id: eventId, source_relative_path: sourceRelativePath };
  if (gallery) {
    const assignment = body.assignment as { relativePath?: unknown; personId?: unknown } | undefined;
    try {
      payload = normalizeGalleryImportPayload({
        ...payload,
        delivery_kind: body.deliveryKind,
        source_file: assignment?.relativePath,
        person_id: assignment?.personId,
      });
    } catch (error) {
      return Response.json({ ok: false, error: error instanceof Error ? error.message : "사진 연결 정보를 확인해 주세요." }, { status: 400 });
    }
    if (payload.person_id) {
      const { data: person } = await db.from("person_select_people").select("id")
        .eq("id", payload.person_id).eq("event_id", eventId).maybeSingle();
      if (!person) return Response.json({ ok: false, error: "이 행사에 등록된 참석자를 선택해 주세요." }, { status: 404 });
    }
  }
  const { data: active } = await db.from("remote_jobs").select("id,status,progress,result,error,payload")
    .eq("action", action)
    .eq("payload->>event_id", eventId)
    .in("status", ["QUEUED", "RUNNING"])
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (active) {
    const { payload: activePayload, ...job } = active;
    if (gallery && ["source_relative_path", "delivery_kind", "source_file", "person_id"]
      .some((key) => activePayload?.[key] !== payload[key])) {
      return Response.json({ ok: false, error: "진행 중인 사진 가져오기가 끝나면 다시 시도해 주세요." }, { status: 409 });
    }
    return Response.json({ ok: true, job, reused: true });
  }
  const { data, error } = await db.from("remote_jobs").insert({
    action,
    payload,
    target_worker: getConfiguredWorkerId(),
    status: "QUEUED",
  }).select("id,status,progress,result,error").single();
  if (error) return Response.json({ ok: false, error: error.message }, { status: 400 });
  return Response.json({ ok: true, job: data, reused: false });
}
