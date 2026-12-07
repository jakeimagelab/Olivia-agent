import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { documentLinkErrorResponse, resolveProjectDocumentLink } from "@/lib/clients/documentLinking";
import {
  generateContiDraft,
  type ContiDoctorInput,
  type GenerateContiInput,
  type HospitalSpaceRow,
  type HospitalStaffRow,
  type SceneTemplateRow,
} from "@/lib/conti/generate";
import { buildCodeSceneTemplates, getDepartmentDefinition } from "@/lib/conti/departmentTaxonomy";
import { enrichContiScenes } from "@/lib/conti/aiEnrichment";
import { createCanonicalConti } from "@/lib/conti/canonicalService";
import { syncAfterDocumentSave } from "@/lib/clients/documentWorkflow";
import { inferContiShotType } from "@/lib/conti/shotType";
import { listPendingHospitalEdits } from "@/lib/conti/sceneCollaboration";
import { contiIntakeSchema } from "@/lib/conti/homepageInput";
import { normalizeContiStudioState } from "@/lib/conti/studioState";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function isMissingV2Column(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return error.code === "PGRST204" || /schema cache|column .* does not exist/i.test(error.message ?? "");
}

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  if (params.get("list") === "1") {
    const db = getSupabaseAdmin();
    const limit = Math.min(Math.max(Number(params.get("limit")) || 30, 1), 60);
    const search = (params.get("query") ?? "").trim().toLocaleLowerCase("ko-KR");
    const runsResult = await db.from("conti_runs").select("*").order("updated_at", { ascending: false }).limit(limit);
    if (runsResult.error) return NextResponse.json({ ok: false, error: "이전 콘티를 불러오지 못했습니다." }, { status: 500 });
    const rawRuns = runsResult.data ?? [];
    const hospitalNames = new Map<string, string>();
    const hospitalIds = [...new Set(rawRuns.map((run) => run.hospital_id).filter(Boolean))];
    if (hospitalIds.length) {
      const clientsResult = await db.from("clients").select("id,hospital_name").in("id", hospitalIds);
      if (!clientsResult.error) for (const client of clientsResult.data ?? []) hospitalNames.set(client.id, client.hospital_name || "");
    }
    const runs = rawRuns.filter((run) => {
      if (!search) return true;
      return [run.hospital_name || hospitalNames.get(run.hospital_id), normalizeContiStudioState(run.studio_state).importTitle, run.specialty].filter(Boolean).join(" ").toLocaleLowerCase("ko-KR").includes(search);
    });
    const runIds = runs.map((run) => run.id);
    const sceneCounts = new Map<string, number>();
    if (runIds.length) {
      const scenesResult = await db.from("conti_scenes").select("run_id").in("run_id", runIds);
      if (scenesResult.error) return NextResponse.json({ ok: false, error: "이전 콘티 장면을 확인하지 못했습니다." }, { status: 500 });
      for (const scene of scenesResult.data ?? []) sceneCounts.set(scene.run_id, (sceneCounts.get(scene.run_id) ?? 0) + 1);
    }
    const hospitalEditCounts = new Map<string, number>();
    try {
      for (const edit of await listPendingHospitalEdits(runIds)) {
        hospitalEditCounts.set(edit.run_id, (hospitalEditCounts.get(edit.run_id) ?? 0) + edit.fields.length);
      }
    } catch (error) {
      return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "병원 수정 내역을 확인하지 못했습니다." }, { status: 500 });
    }
    return NextResponse.json({ ok: true, runs: runs.map((run) => ({
      ...run,
      hospital_name: run.hospital_name || hospitalNames.get(run.hospital_id) || "",
      import_title: normalizeContiStudioState(run.studio_state).importTitle,
      scene_count: sceneCounts.get(run.id) ?? 0,
      hospital_edit_count: hospitalEditCounts.get(run.id) ?? 0,
    })) });
  }
  const resourceId = params.get("resourceId");
  const workflowRunId = params.get("workflowRunId");
  const clientId = params.get("clientId");
  if (!resourceId && !workflowRunId && !clientId) return NextResponse.json({ ok: false, error: "조회 기준이 필요합니다." }, { status: 400 });

  const db = getSupabaseAdmin();
  let query = db.from("conti_runs").select("*").order("updated_at", { ascending: false }).limit(1);
  if (resourceId) query = query.or(`id.eq.${resourceId},legacy_save_id.eq.${resourceId}`);
  if (workflowRunId) query = query.eq("workflow_run_id", workflowRunId);
  if (clientId) query = query.eq("hospital_id", clientId);
  let { data, error } = await query.maybeSingle();
  // 신규 연결 컬럼이 아직 적용되지 않은 DB에서도 기존 hospital_id로 마지막 run을 찾는다.
  if (error && isMissingV2Column(error)) {
    if (!clientId) return NextResponse.json({ ok: true, run: null, legacySchema: true });
    let fallbackQuery = db.from("conti_runs").select("*").eq("hospital_id", clientId).order("updated_at", { ascending: false }).limit(1);
    if (workflowRunId) fallbackQuery = fallbackQuery.eq("workflow_run_id", workflowRunId);
    const fallback = await fallbackQuery.maybeSingle();
    data = fallback.data;
    error = fallback.error;
  }
  if (error) return NextResponse.json({ ok: false, error: "콘티를 불러오지 못했습니다." }, { status: 500 });
  return NextResponse.json({ ok: true, run: data ?? null });
}

// 새 결정론적 콘티 생성: checked를 고정 taxonomy에 매칭해 Scene 골격을 만들고,
// 선택적으로 AI가 같은 Scene id 집합 안에서 촬영 정보를 보강한 뒤 저장한다.
export async function POST(request: NextRequest) {
  // Desktop API와 Hermes MCP가 기본적으로 같은 canonical service를 사용한다. 운영 중 긴급
  // rollback이 필요할 때만 명시적으로 legacy를 선택하며, 새 기능은 아래 경로에 추가하지 않는다.
  if (process.env.OLIVIA_CONTI_SERVICE_ENGINE !== "legacy") {
    try {
      const serviceBody = await request.clone().json();
      const intake = serviceBody?.intake !== undefined ? contiIntakeSchema.safeParse(serviceBody.intake) : undefined;
      if (intake && !intake.success) return NextResponse.json({ ok: false, error: "홈페이지 정보와 촬영일 입력값을 확인해 주세요." }, { status: 400 });
      if (!serviceBody?.specialty || !getDepartmentDefinition(serviceBody.specialty)) {
        return NextResponse.json({ ok: false, error: "지원하는 진료과를 선택해야 합니다." }, { status: 400 });
      }
      const link = await resolveProjectDocumentLink(getSupabaseAdmin(), {
        hospitalName: serviceBody.hospitalName || intake?.data.sourceInfo?.hospitalName,
        requestedClientId: serviceBody.hospitalId, requestedRunId: serviceBody.workflowRunId,
      });
      return NextResponse.json(await createCanonicalConti({
        hospitalId: link.clientId,
        hospitalName: typeof serviceBody?.hospitalName === "string" ? serviceBody.hospitalName.trim().slice(0, 160) : undefined,
        intake: intake?.data,
        specialty: serviceBody?.specialty,
        doctorCount: serviceBody?.doctorCount,
        doctors: serviceBody?.doctors,
        staffFlags: serviceBody?.staffFlags,
        otherStaffRole: serviceBody?.otherStaffRole,
        harmony: serviceBody?.harmony,
        personalOptions: serviceBody?.personalOptions,
        checked: serviceBody?.checked,
        extraItems: serviceBody?.extraItems,
        workflowRunId: link.workflowRunId,
        resourceId: serviceBody?.resourceId,
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : "콘티 생성에 실패했습니다.";
      return documentLinkErrorResponse(error) ?? NextResponse.json({ ok: false, error: message }, { status: /지원하는 진료과/.test(message) ? 400 : 500 });
    }
  }
  const body = await request.json();
  const {
    hospitalId: requestedClientId,
    specialty,
    doctorCount,
    doctors,
    staffFlags,
    harmony,
    personalOptions,
    checked,
    otherStaffRole,
    extraItems,
    workflowRunId: requestedRunId,
    resourceId,
  }: {
    hospitalId?: string | null;
    specialty?: string;
    doctorCount?: number;
    doctors?: ContiDoctorInput[];
    staffFlags?: { siljang?: boolean; jikwon?: boolean; other?: boolean };
    otherStaffRole?: string;
    harmony?: boolean;
    personalOptions?: { makeup?: boolean; profile?: boolean };
    checked?: Record<string, string[]>;
    extraItems?: string[];
    workflowRunId?: string;
    resourceId?: string;
  } = body ?? {};

  if (!specialty || !getDepartmentDefinition(specialty)) {
    return NextResponse.json({ ok: false, error: "지원하는 진료과를 선택해야 합니다." }, { status: 400 });
  }

  const db = getSupabaseAdmin();

  let link;
  try {
    link = await resolveProjectDocumentLink(db, {
      hospitalName: body.hospitalName, requestedClientId, requestedRunId,
    });
  } catch (error) {
    return documentLinkErrorResponse(error)
      ?? NextResponse.json({ ok: false, error: "콘티를 연결할 촬영 건을 확인하지 못했습니다." }, { status: 500 });
  }
  const { clientId: hospitalId, workflowRunId } = link;

  // Scene 골격은 고정 taxonomy만 사용한다. scene_templates는 향후 AI 참고 데이터일 뿐
  // 체크 목록이나 Scene 존재 여부를 바꾸지 못한다.
  const templates: SceneTemplateRow[] = buildCodeSceneTemplates(specialty);

  let hospitalSpaces: HospitalSpaceRow[] = [];
  let hospitalStaff: HospitalStaffRow[] = [];
  if (hospitalId) {
    const [{ data: spaceRows, error: spacesError }, { data: staffRows, error: staffError }] = await Promise.all([
      db.from("hospital_spaces").select("id, name, space_type, floor").eq("hospital_id", hospitalId),
      db.from("hospital_staff").select("id, name, role").eq("hospital_id", hospitalId),
    ]);
    hospitalSpaces = spacesError ? [] : spaceRows ?? [];
    hospitalStaff = staffError ? [] : staffRows ?? [];
  }

  const input: GenerateContiInput = {
    specialty,
    doctorCount: Array.isArray(doctors) && doctors.some((doctor) => doctor.name.trim()) ? doctors.filter((doctor) => doctor.name.trim()).length : doctorCount && doctorCount > 0 ? doctorCount : 1,
    doctors: Array.isArray(doctors) ? doctors.filter((doctor) => doctor.name.trim()) : [],
    staffFlags: { siljang: Boolean(staffFlags?.siljang), jikwon: Boolean(staffFlags?.jikwon), other: Boolean(staffFlags?.other) },
    otherStaffRole: typeof otherStaffRole === "string" ? otherStaffRole : "",
    harmony: Boolean(harmony),
    personalOptions,
    checked: checked ?? {},
    extraItems: Array.isArray(extraItems) ? extraItems.filter((item): item is string => typeof item === "string") : [],
  };

  const skeleton = generateContiDraft(input, {
    templates,
    hospitalSpaces,
    hospitalStaff,
  });
  const result = { ...skeleton, scenes: await enrichContiScenes(skeleton.scenes) };

  const baseRunFields = {
    hospital_id: hospitalId ?? null,
    specialty,
    doctor_count: input.doctorCount,
    staff_flags: input.staffFlags,
    harmony: input.harmony,
    checked: input.checked,
  };
  const fullRunFields = {
    ...baseRunFields,
    legacy_save_id: resourceId ?? null,
    workflow_run_id: workflowRunId ?? null,
    other_staff_role: input.otherStaffRole,
    custom_items: input.extraItems,
  };

  let runResult = await db.from("conti_runs").insert(fullRunFields).select("*").single();
  // 이전 스키마에도 촬영 건 연결을 유지한 채 선택 필드만 제외한다.
  if (runResult.error && isMissingV2Column(runResult.error)) {
    runResult = await db.from("conti_runs").insert({ ...baseRunFields, workflow_run_id: workflowRunId }).select("*").single();
  }
  const { data: run, error: runError } = runResult;
  if (runError || !run) {
    return NextResponse.json({ ok: false, error: "콘티 저장 공간을 준비하지 못했습니다. 잠시 후 다시 시도해 주세요." }, { status: 500 });
  }

  const { data: insertedGroups, error: groupsError } = await db
    .from("conti_groups")
    .insert(result.groups.map((g) => ({ run_id: run.id, name: g.name, sort: g.sort })))
    .select("id, name, sort");
  if (groupsError) {
    await db.from("conti_runs").delete().eq("id", run.id);
    return NextResponse.json({ ok: false, error: groupsError.message }, { status: 500 });
  }

  const groupIdByName = new Map((insertedGroups ?? []).map((g) => [g.name, g.id]));

  const sceneRows = result.scenes.map((s) => ({
    run_id: run.id,
    group_id: groupIdByName.get(s.group) ?? null,
    sort: s.sort,
    name: s.name,
    space_text: s.spaceText,
    minutes: s.minutes,
    keyword: s.keyword,
    description: s.description,
    procedures: s.procedures,
    people_text: s.peopleText,
    patient_role_text: s.patientRoleText,
    preparation_text: s.preparationText,
    note: s.note,
    template_id: s.templateId?.startsWith("code:") ? null : s.templateId,
    field_sources: s.fieldSources,
    shot_type: s.shotType ?? inferContiShotType({ name: s.name, groupName: s.group }),
  }));

  let scenesResult = await db.from("conti_scenes").insert(sceneRows).select("*");
  if (scenesResult.error && isMissingV2Column(scenesResult.error)) {
    const legacySceneRows = sceneRows.map(({ preparation_text, shot_type, ...scene }) => {
      void preparation_text;
      void shot_type;
      return scene;
    });
    scenesResult = await db.from("conti_scenes").insert(legacySceneRows).select("*");
  }
  const { data: insertedScenes, error: scenesError } = scenesResult;
  if (scenesError) {
    await db.from("conti_runs").delete().eq("id", run.id);
    return NextResponse.json({ ok: false, error: "콘티 장면을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요." }, { status: 500 });
  }

  if (run.hospital_id && run.workflow_run_id) await syncAfterDocumentSave(db, { clientId: run.hospital_id, workflowRunId: run.workflow_run_id });

  return NextResponse.json({
    ok: true,
    run,
    groups: insertedGroups,
    scenes: insertedScenes,
    spaceMatchStats: result.spaceMatchStats,
  });
}
