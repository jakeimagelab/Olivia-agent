import type { NextRequest } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";
import { isRemoteJobUuid } from "@/lib/remote-jobs/requestValidation";
import { readAllPersonSelectRows } from "@/lib/person-select/paging";
import { PERSON_SELECT_RAW_COPY_SOURCES, personSelectRawCopyResult } from "@/lib/person-select/rawCopyResult";
import { BRIDGE_RAW_CHECKED_ACTION, type BridgeRawCopyResult } from "@/lib/selectMatch/bridgeRawCopyTypes";

export const dynamic = "force-dynamic";

/** 사진프로젝트에서 시작한 RAW 매칭이 끝나면 결과를 프로젝트에 남긴다. */
export async function POST(request: NextRequest, context: { params: Promise<{ eventId: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { eventId } = await context.params;
  const body = await request.json().catch(() => null) as { jobId?: unknown; source?: unknown } | null;
  const source = PERSON_SELECT_RAW_COPY_SOURCES.find((value) => value === body?.source);
  if (!isRemoteJobUuid(eventId) || typeof body?.jobId !== "string" || !isRemoteJobUuid(body.jobId) || !source) {
    return Response.json({ ok: false, error: "RAW 작업을 확인해 주세요." }, { status: 400 });
  }
  const db = getSupabaseAdmin();
  try {
    const [job, event, images, people] = await Promise.all([
      db.from("remote_jobs").select("action,status,payload,result,completed_at").eq("id", body.jobId).maybeSingle(),
      db.from("person_select_events").select("id,raw_match_result").eq("id", eventId).maybeSingle(),
      readAllPersonSelectRows((from, to) => db.from("person_select_images")
        .select("source_rel_path,owner_person_id,owner_group").eq("event_id", eventId).order("id").range(from, to)),
      db.from("person_select_people").select("id,display_name").eq("event_id", eventId),
    ]);
    if (job.error || event.error || people.error) throw job.error ?? event.error ?? people.error;
    if (!event.data) return Response.json({ ok: false, error: "프로젝트를 찾을 수 없습니다." }, { status: 404 });
    const mode = job.data?.payload?.mode;
    if (job.data?.action !== BRIDGE_RAW_CHECKED_ACTION || job.data.status !== "COMPLETED" || !job.data.result
      || (mode !== "copy" && mode !== "move")) {
      return Response.json({ ok: false, error: "완료된 RAW 매칭 작업이 아닙니다." }, { status: 409 });
    }
    const names = new Map((people.data ?? []).map((person) => [person.id as string, person.display_name as string]));
    const ownerByPath = new Map(images.map((image) => [
      image.source_rel_path as string, names.get(image.owner_person_id) ?? image.owner_group ?? "공용 사진",
    ]));
    const { error } = await db.from("person_select_events").update({
      raw_match_result: personSelectRawCopyResult({
        result: job.data.result as BridgeRawCopyResult, mode, source, ownerByPath, previous: event.data.raw_match_result,
      }),
      raw_matched_at: job.data.completed_at ?? new Date().toISOString(),
    }).eq("id", eventId);
    if (error) throw error;
    return Response.json({ ok: true });
  } catch (error) {
    console.error("[person-select] raw copy result failed", { eventId, error });
    return Response.json({ ok: false, error: "RAW 매칭 결과를 프로젝트에 남기지 못했습니다." }, { status: 500 });
  }
}
