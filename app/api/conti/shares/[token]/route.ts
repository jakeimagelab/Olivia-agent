import { NextRequest, NextResponse } from "next/server";
import { normalizeContiStudioState } from "@/lib/conti/studioState";
import type { ContiDoctor } from "@/components/conti/v2/types";
import { getSupabaseAdmin } from "@/lib/supabase";
import {
  applyContiSceneChanges, ContiSceneRequestError, isRecord, parseContiSceneOrder,
  parseHospitalDeleteRequest, parseHospitalSceneAddition, parseHospitalScenePatches, toHospitalScene,
} from "@/lib/conti/sceneCollaboration";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ token: string }> };
const ALLOWED_KEYS = new Set(["checklistCompleted", "checklistAssignees", "doctors", "timelineOrder", "hospitalRequestNote", "shootTypes", "submitted", "scenes", "sceneOrder"]);

async function resolveWritableShare(token: string) {
  const result = await getSupabaseAdmin().from("conti_run_shares")
    .select("id,run_id,audience,can_edit,revoked_at").eq("token", token).maybeSingle();
  if (result.error || !result.data || result.data.revoked_at) throw new ContiSceneRequestError("유효하지 않은 공유 링크입니다.", 404);
  if (result.data.audience !== "hospital" || !result.data.can_edit) throw new ContiSceneRequestError("이 링크에는 작성 권한이 없습니다.", 403);
  return result.data;
}

function sceneFailure(error: unknown) {
  if (error instanceof ContiSceneRequestError) return NextResponse.json({ ok: false, error: error.message }, { status: error.status });
  return NextResponse.json({ ok: false, error: "장면을 저장하지 못했습니다." }, { status: 500 });
}

async function sceneMutation(request: NextRequest, params: Params, method: "POST" | "DELETE") {
  try {
    const share = await resolveWritableShare((await params.params).token);
    const body = await request.json().catch(() => null);
    if (!isRecord(body)) throw new ContiSceneRequestError("저장할 값이 올바르지 않습니다.", 400);
    const result = await applyContiSceneChanges({
      runId: share.run_id, shareId: share.id,
      ...(method === "POST" ? { newScene: parseHospitalSceneAddition(body) } : { patches: [parseHospitalDeleteRequest(body)] }),
    });
    return NextResponse.json({ ok: true, editedAt: result.editedAt, scenes: result.scenes.map(toHospitalScene) }, { status: method === "POST" ? 201 : 200 });
  } catch (error) { return sceneFailure(error); }
}

export async function POST(request: NextRequest, params: Params) {
  return sceneMutation(request, params, "POST");
}

export async function DELETE(request: NextRequest, params: Params) {
  return sceneMutation(request, params, "DELETE");
}

function textRecord(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) return null;
  const output: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") return null;
    output[key] = entry.slice(0, 120);
  }
  return output;
}

function booleanRecord(value: unknown): Record<string, boolean> | null {
  if (!isRecord(value)) return null;
  const output: Record<string, boolean> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "boolean") return null;
    output[key] = entry;
  }
  return output;
}

export async function PATCH(request: NextRequest, { params }: Params) {
  let share;
  try { share = await resolveWritableShare((await params).token); }
  catch (error) { return sceneFailure(error); }
  const db = getSupabaseAdmin();

  const body = await request.json().catch(() => null);
  if (!isRecord(body)) return NextResponse.json({ ok: false, error: "저장할 값이 올바르지 않습니다." }, { status: 400 });
  const unknownKeys = Object.keys(body).filter((key) => !ALLOWED_KEYS.has(key));
  if (unknownKeys.length) return NextResponse.json({ ok: false, error: `병원 링크에서 수정할 수 없는 항목입니다: ${unknownKeys.join(", ")}` }, { status: 400 });
  if ("scenes" in body || "sceneOrder" in body) {
    if (Object.keys(body).length !== 1) return NextResponse.json({ ok: false, error: "장면 내용과 장면 순서는 각각 저장해 주세요." }, { status: 400 });
    try {
      const result = await applyContiSceneChanges({
        runId: share.run_id, shareId: share.id,
        ...("scenes" in body ? { patches: parseHospitalScenePatches(body.scenes) } : { order: parseContiSceneOrder(body.sceneOrder) }),
      });
      return NextResponse.json({ ok: true, editedAt: result.editedAt, scenes: result.scenes.map(toHospitalScene) });
    } catch (error) { return sceneFailure(error); }
  }
  if ("submitted" in body && typeof body.submitted !== "boolean") return NextResponse.json({ ok: false, error: "작성 완료 값이 올바르지 않습니다." }, { status: 400 });

  const runResult = await db.from("conti_runs").select("id,doctors,doctor_count,studio_state,hospital_id").eq("id", share.run_id).maybeSingle();
  if (runResult.error || !runResult.data) return NextResponse.json({ ok: false, error: "콘티를 찾지 못했습니다." }, { status: 404 });
  const currentDoctors = Array.isArray(runResult.data.doctors) ? runResult.data.doctors as ContiDoctor[] : [];
  const nextState = normalizeContiStudioState(runResult.data.studio_state);
  const runPatch: Record<string, unknown> = {};

  if ("shootTypes" in body) {
    const allowed = new Set(["scene", "profile", "interior"]);
    if (!Array.isArray(body.shootTypes) || body.shootTypes.some((entry) => typeof entry !== "string" || !allowed.has(entry))) {
      return NextResponse.json({ ok: false, error: "병원에서는 연출·프로필·인테리어 촬영 종류만 수정할 수 있습니다." }, { status: 400 });
    }
    const editable = [...new Set(body.shootTypes)] as Array<"scene" | "profile" | "interior">;
    nextState.shootSetup.shootTypes = [
      ...(nextState.shootSetup.shootTypes.includes("group") ? ["group" as const] : []),
      ...editable,
    ];
  }

  if ("checklistCompleted" in body) {
    const value = booleanRecord(body.checklistCompleted);
    if (!value) return NextResponse.json({ ok: false, error: "준비사항 체크 값이 올바르지 않습니다." }, { status: 400 });
    nextState.checklistCompleted = value;
  }
  if ("checklistAssignees" in body) {
    const value = textRecord(body.checklistAssignees);
    if (!value) return NextResponse.json({ ok: false, error: "준비사항 담당자 값이 올바르지 않습니다." }, { status: 400 });
    nextState.checklistAssignees = value;
  }
  if ("timelineOrder" in body) {
    if (!Array.isArray(body.timelineOrder) || body.timelineOrder.some((entry) => typeof entry !== "string")) return NextResponse.json({ ok: false, error: "촬영 순서 값이 올바르지 않습니다." }, { status: 400 });
    nextState.timelineOrder = body.timelineOrder;
  }
  if ("hospitalRequestNote" in body) {
    if (typeof body.hospitalRequestNote !== "string") return NextResponse.json({ ok: false, error: "요청 메모가 올바르지 않습니다." }, { status: 400 });
    nextState.hospitalRequestNote = body.hospitalRequestNote.slice(0, 4000);
  }
  if ("doctors" in body) {
    if (!Array.isArray(body.doctors)) return NextResponse.json({ ok: false, error: "의료진 명단이 올바르지 않습니다." }, { status: 400 });
    const editableById = new Map<string, { name: string; day: string | null }>();
    for (const raw of body.doctors) {
      if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.name !== "string" || !(raw.day == null || typeof raw.day === "string") || Object.keys(raw).some((key) => !["id", "name", "day"].includes(key))) {
        return NextResponse.json({ ok: false, error: "병원에서는 의료진 이름과 촬영일만 수정할 수 있습니다." }, { status: 400 });
      }
      editableById.set(raw.id, { name: raw.name.slice(0, 120), day: raw.day ? raw.day.slice(0, 40) : null });
    }
    const doctors = currentDoctors.map((doctor) => editableById.has(doctor.id) ? { ...doctor, ...editableById.get(doctor.id) } : doctor);
    runPatch.doctors = doctors;
    runPatch.doctor_count = doctors.length;
  }

  runPatch.studio_state = nextState;
  const savedAt = new Date().toISOString();
  const saveResult = await db.from("conti_runs").update(runPatch).eq("id", share.run_id);
  if (saveResult.error) return NextResponse.json({ ok: false, error: saveResult.error.message }, { status: 500 });
  const submitted = body.submitted === true;
  const sharePatch = { edited_at: savedAt, ...(submitted ? { submitted_at: savedAt } : {}) };
  const shareUpdate = await db.from("conti_run_shares").update(sharePatch).eq("id", share.id);
  if (shareUpdate.error) return NextResponse.json({ ok: false, error: shareUpdate.error.message }, { status: 500 });

  if (submitted) {
    await db.from("olivia_notification_history").insert({
      notification_key: `conti-hospital-submitted:${share.id}:${savedAt.slice(0, 16)}`,
      notification_type: "conti.hospital_submitted",
      client_id: runResult.data.hospital_id ?? null,
      channel: "dashboard",
      title: "병원에서 촬영 콘티 작성을 완료했습니다.",
      message: "준비사항과 의료진 배정 내용을 확인해 주세요.",
      delivery_status: "queued",
      scheduled_at: savedAt,
    });
  }

  return NextResponse.json({ ok: true, editedAt: savedAt, submittedAt: submitted ? savedAt : undefined });
}
