import { getSupabaseAdmin } from "@/lib/supabase";
import { generateContiDraft, type ContiDoctorInput, type GenerateContiInput, type HospitalSpaceRow, type HospitalStaffRow, type SceneTemplateRow } from "@/lib/conti/generate";
import { buildCodeSceneTemplates, CONTI_GROUP_COLORS, getDepartmentDefinition } from "@/lib/conti/departmentTaxonomy";
import { enrichContiScenesWithStatus } from "@/lib/conti/aiEnrichment";
import { createDefaultContiStudioState, normalizeContiStudioState, type ContiStudioState } from "@/lib/conti/studioState";
import { resolveProjectDocumentLink } from "@/lib/clients/documentLinking";
import { syncAfterDocumentSave } from "@/lib/clients/documentWorkflow";
import { removeUnsupportedContiSceneColumn } from "@/lib/conti/schemaCompatibility";
import { MANDATORY_OPENING_NAMES, type ContiSceneRecommendation } from "@/lib/conti/sceneRecommendations";
import { automaticContiShotType, inferContiShotType, isContiShotType } from "@/lib/conti/shotType";
import { generateContiIntakeDraft } from "@/lib/conti/intakeDraft";
import { defaultContiShootDay, formatShootDay, parseExcelShootDay, type ContiShootDay, type ContiShootDayInput } from "@/lib/conti/shootDays";
import type { ContiIntake } from "@/lib/conti/homepageInput";
import { CONTI_EXCEL_COLUMNS, type ContiExcelImport } from "@/lib/conti/excelColumns";
import { createChecklistItemId } from "@/lib/conti/deriveChecklist";
import { CONTI_SCENE_CONFLICT } from "@/lib/conti/hospitalSceneFields";
import { applyContiSceneChanges, ContiSceneRequestError, isContiTimestamp, isContiUuid, listPendingHospitalEdits } from "@/lib/conti/sceneCollaboration";

export type CanonicalContiPayload = {
  ok: true;
  run: Record<string, unknown>;
  groups: Array<Record<string, unknown>>;
  scenes: Array<Record<string, unknown>>;
  spaceMatchStats?: unknown;
  warnings?: string[];
  shootDays?: ContiShootDay[];
};

export type CreateCanonicalContiInput = {
  hospitalId?: string | null;
  hospitalName?: string | null;
  specialty: string;
  doctorCount?: number;
  doctors?: ContiDoctorInput[];
  staffFlags?: { siljang?: boolean; jikwon?: boolean; other?: boolean };
  otherStaffRole?: string;
  harmony?: boolean;
  personalOptions?: { makeup?: boolean; profile?: boolean };
  checked?: Record<string, string[]>;
  extraItems?: string[];
  workflowRunId?: string | null;
  resourceId?: string | null;
  intake?: ContiIntake;
};

export type ImportCanonicalContiInput = {
  hospitalId?: string | null;
  hospitalName?: string | null;
  workflowRunId?: string | null;
  title?: string | null;
  conti?: Array<Record<string, unknown>>;
  excel?: ContiExcelImport;
  checklist?: Array<Record<string, unknown>>;
  schedule?: Array<Record<string, unknown>>;
};

async function ensureCanonicalContiGroup(runId: string, name: string): Promise<Record<string, unknown>> {
  const db = getSupabaseAdmin();
  const existing = await db.from("conti_groups").select("*").eq("run_id", runId).eq("name", name).order("sort").limit(1).maybeSingle();
  if (existing.error) throw new Error(existing.error.message);
  if (existing.data) return existing.data as Record<string, unknown>;

  const last = await db.from("conti_groups").select("sort").eq("run_id", runId).order("sort", { ascending: false }).limit(1);
  if (last.error) throw new Error(last.error.message);
  const inserted = await db.from("conti_groups").insert({ run_id: runId, name, sort: (last.data?.[0]?.sort ?? -1) + 1 }).select("*").single();
  if (inserted.error || !inserted.data) throw new Error(inserted.error?.message ?? "콘티 구분을 저장하지 못했습니다.");
  return inserted.data as Record<string, unknown>;
}

function isMissingV2Column(error: { code?: string; message?: string } | null): boolean {
  return Boolean(error && (error.code === "PGRST204" || /schema cache|column .* does not exist/i.test(error.message ?? "")));
}

async function readContiShootDays(runId: string): Promise<ContiShootDay[]> {
  const result = await getSupabaseAdmin().from("conti_shoot_days").select("*").eq("run_id", runId).order("sort").order("id");
  if (result.error?.code === "PGRST205" || result.error?.code === "42P01") return [];
  if (result.error) throw new Error("촬영일을 불러오지 못했습니다.");
  return result.data as ContiShootDay[];
}

async function persistContiShootDays(runId: string, days: ContiShootDayInput[], state: ContiStudioState): Promise<ContiShootDay[]> {
  if (!days.length) return [];
  const result = await getSupabaseAdmin().from("conti_shoot_days").insert(days.map(({ label, date, place }, sort) => ({ run_id: runId, label, date, place, sort }))).select("*");
  if (result.error) {
    const missing = result.error.code === "PGRST205" || result.error.code === "42P01";
    throw new Error(missing ? "촬영일 DB 마이그레이션이 필요합니다." : "촬영일을 저장하지 못했습니다.");
  }
  const saved = (result.data as ContiShootDay[]).sort((a, b) => a.sort - b.sort);
  state.scheduleSegments = saved.map((day) => {
    const existing = state.scheduleSegments.find((segment) => segment.id === day.id);
    return { ...existing, id: day.id, label: formatShootDay(day), date: day.date ?? undefined, startTime: existing?.startTime ?? "09:00", endTime: existing?.endTime ?? "18:00" };
  });
  return saved;
}

export async function getCanonicalConti(runId: string): Promise<CanonicalContiPayload> {
  const db = getSupabaseAdmin();
  const { data: run, error: runError } = await db.from("conti_runs").select("*").eq("id", runId).maybeSingle();
  if (runError) throw new Error(runError.message);
  if (!run) throw new Error("run을 찾을 수 없습니다.");
  const pendingEdits = await listPendingHospitalEdits([runId]);
  const [{ data: groups, error: groupsError }, { data: scenes, error: scenesError }, shootDays] = await Promise.all([
    db.from("conti_groups").select("*").eq("run_id", runId).order("sort"),
    db.from("conti_scenes").select("*").eq("run_id", runId).order("sort").order("id"),
    readContiShootDays(runId),
  ]);
  if (groupsError) throw new Error(groupsError.message);
  if (scenesError) throw new Error(scenesError.message);
  let normalizedGroups = [...(groups ?? [])] as Array<Record<string, unknown>>;
  const pendingByScene = new Map(pendingEdits.map((edit) => [edit.scene_id, { fields: edit.fields, through: edit.through }]));
  let normalizedScenes = (scenes ?? []).map((scene) => ({ ...scene, hospital_edit: pendingByScene.get(scene.id) })) as Array<Record<string, unknown>>;
  const groupNames = new Map(normalizedGroups.map((group) => [String(group.id), String(group.name ?? "")]));
  const misplacedOpeningIds = normalizedScenes
    .filter((scene) => {
      const sources = scene.field_sources as Record<string, unknown> | undefined;
      return sources?.scene_code !== "excel" && sources?.scene_code !== "hospital" && sources?.name !== "hospital";
    })
    .filter((scene) => MANDATORY_OPENING_NAMES.includes(String(scene.name ?? "") as (typeof MANDATORY_OPENING_NAMES)[number]))
    .filter((scene) => groupNames.get(String(scene.group_id ?? "")) !== "단체")
    .map((scene) => String(scene.id));
  if (misplacedOpeningIds.length) {
    const collectiveGroup = await ensureCanonicalContiGroup(runId, "단체");
    const collectiveGroupId = String(collectiveGroup.id);
    const repairedRows = await Promise.all(normalizedScenes.filter((scene) => misplacedOpeningIds.includes(String(scene.id))).map(async (scene) => {
      const repaired = await db.from("conti_scenes").update({ group_id: collectiveGroupId }).eq("id", scene.id).eq("updated_at", scene.updated_at).select("*").maybeSingle();
      if (repaired.error) throw new Error(repaired.error.message);
      return [scene.id, repaired.data] as const;
    }));
    if (!normalizedGroups.some((group) => String(group.id) === collectiveGroupId)) normalizedGroups = [...normalizedGroups, collectiveGroup].sort((left, right) => Number(left.sort ?? 0) - Number(right.sort ?? 0));
    const repairedById = new Map(repairedRows);
    normalizedScenes = normalizedScenes.map((scene) => ({ ...scene, ...repairedById.get(scene.id) }));
  }
  let hospitalName = String(run.hospital_name || run.source_info?.hospitalName || "");
  if (run.hospital_id && !hospitalName) {
    const client = await db.from("clients").select("hospital_name").eq("id", run.hospital_id).maybeSingle();
    if (!client.error) hospitalName = client.data?.hospital_name?.trim() ?? "";
  }
  return { ok: true, run: { ...run, hospital_name: hospitalName }, groups: normalizedGroups, scenes: normalizedScenes, shootDays };
}

export async function createCanonicalConti(source: CreateCanonicalContiInput): Promise<CanonicalContiPayload> {
  if (!source.specialty || !getDepartmentDefinition(source.specialty)) throw new Error("지원하는 진료과를 선택해야 합니다.");
  const db = getSupabaseAdmin();
  const templates: SceneTemplateRow[] = buildCodeSceneTemplates(source.specialty);
  let hospitalSpaces: HospitalSpaceRow[] = [];
  let hospitalStaff: HospitalStaffRow[] = [];
  let hospitalName = source.hospitalName?.trim() ?? "";
  const warnings: string[] = [];
  if (source.hospitalId) {
    const [spacesResult, staffResult, hospitalResult] = await Promise.all([
      db.from("hospital_spaces").select("id, name, space_type, floor").eq("hospital_id", source.hospitalId),
      db.from("hospital_staff").select("id, name, role").eq("hospital_id", source.hospitalId),
      db.from("clients").select("hospital_name").eq("id", source.hospitalId).maybeSingle(),
    ]);
    hospitalSpaces = spacesResult.error ? [] : spacesResult.data ?? [];
    hospitalStaff = staffResult.error ? [] : staffResult.data ?? [];
    if (spacesResult.error) warnings.push("병원 공간 정보를 읽지 못해 장소 자동 매칭 없이 만들었습니다.");
    if (staffResult.error) warnings.push("병원 직원 정보를 읽지 못해 역할 이름으로 만들었습니다.");
    if (!hospitalName && !hospitalResult.error) hospitalName = hospitalResult.data?.hospital_name?.trim() ?? "";
  }
  const input: GenerateContiInput = {
    specialty: source.specialty,
    doctorCount: Array.isArray(source.doctors) && source.doctors.some((doctor) => doctor.name.trim()) ? source.doctors.filter((doctor) => doctor.name.trim()).length : source.doctorCount && source.doctorCount > 0 ? source.doctorCount : 1,
    doctors: Array.isArray(source.doctors) ? source.doctors.filter((doctor) => doctor.name.trim()) : [],
    staffFlags: { siljang: Boolean(source.staffFlags?.siljang), jikwon: Boolean(source.staffFlags?.jikwon), other: Boolean(source.staffFlags?.other) },
    otherStaffRole: source.otherStaffRole || "",
    harmony: Boolean(source.harmony),
    personalOptions: source.personalOptions,
    checked: source.checked ?? {},
    extraItems: Array.isArray(source.extraItems) ? source.extraItems.filter((item): item is string => typeof item === "string") : [],
  };
  const context = { templates, hospitalSpaces, hospitalStaff };
  const intake = source.intake;
  const skeleton = intake ? generateContiIntakeDraft(input, context, intake) : generateContiDraft(input, context);
  const enrichment = intake ? { scenes: skeleton.scenes } : await enrichContiScenesWithStatus(skeleton.scenes);
  if (enrichment.warning) warnings.push(enrichment.warning);
  const generated = { ...skeleton, scenes: enrichment.scenes };
  const baseRunFields = { hospital_id: source.hospitalId ?? null, specialty: source.specialty, doctor_count: input.doctorCount, staff_flags: input.staffFlags, harmony: input.harmony, checked: input.checked };
  const fullRunFields = { ...baseRunFields, doctors: input.doctors ?? [], legacy_save_id: source.resourceId ?? null, workflow_run_id: source.workflowRunId ?? null, other_staff_role: input.otherStaffRole, custom_items: input.extraItems };
  const intakeFields = intake ? { hospital_name: hospitalName, source_info: intake.sourceInfo ?? null, staff: intake.staff, profile_outfits: input.personalOptions?.profile ? intake.profileOutfits : [] } : {};
  let runResult = await db.from("conti_runs").insert({ ...fullRunFields, ...intakeFields }).select("*").single();
  if (!intake && runResult.error && isMissingV2Column(runResult.error)) {
    runResult = await db.from("conti_runs").insert({ ...baseRunFields, ...(source.workflowRunId ? { workflow_run_id: source.workflowRunId } : {}) }).select("*").single();
    warnings.push("DB 마이그레이션이 필요합니다. 의료진 명단은 이전 형식으로 저장되었습니다.");
  }
  if (runResult.error || !runResult.data) {
    if (intake && isMissingV2Column(runResult.error)) throw new Error("홈페이지 콘티 DB 마이그레이션이 필요합니다.");
    throw new Error("콘티 저장 공간을 준비하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
  const run = runResult.data;
  let shootDays: ContiShootDay[] = [];
  try {
    const studioState = createDefaultContiStudioState();
    shootDays = await persistContiShootDays(run.id, intake?.shootDays ?? [], studioState);
    if (shootDays.length) await updateCanonicalContiRun(run.id, { studioState });
  } catch (error) {
    await db.from("conti_runs").delete().eq("id", run.id);
    throw error;
  }
  const groupsResult = await db.from("conti_groups").insert(generated.groups.map((group) => ({ run_id: run.id, name: group.name, sort: group.sort }))).select("id, name, sort");
  if (groupsResult.error) {
    await db.from("conti_runs").delete().eq("id", run.id);
    throw new Error(groupsResult.error.message);
  }
  const groupIdByName = new Map((groupsResult.data ?? []).map((group) => [group.name, group.id]));
  const sceneRows = generated.scenes.map((scene) => ({
    run_id: run.id, group_id: groupIdByName.get(scene.group) ?? null, sort: scene.sort, scene_code: scene.sceneCode, name: scene.name,
    space_text: scene.spaceText, minutes: scene.minutes, keyword: scene.keyword, description: scene.description,
    procedures: scene.procedures, people_text: scene.peopleText, patient_role_text: scene.patientRoleText,
    preparation_text: scene.preparationText, note: "", internal_note: scene.note,
    template_id: scene.templateId?.startsWith("code:") ? null : scene.templateId, field_sources: scene.fieldSources,
    repeat_scope: scene.repeatScope, media: scene.media, shot_type: scene.shotType,
    ...(shootDays.length ? { shoot_day_id: defaultContiShootDay(shootDays, scene)?.id ?? null } : {}),
  }));
  let scenesResult = await db.from("conti_scenes").insert(sceneRows).select("*");
  if (isMissingV2Column(scenesResult.error) && /internal_note/.test(scenesResult.error?.message ?? "")) {
    scenesResult = await db.from("conti_scenes").insert(sceneRows.map(({ internal_note, ...scene }) => ({ ...scene, note: internal_note }))).select("*");
  }
  if (scenesResult.error && isMissingV2Column(scenesResult.error)) {
    scenesResult = await db.from("conti_scenes").insert(sceneRows.map((scene) => {
      const legacyScene = { ...scene } as Record<string, unknown>;
      legacyScene.note = legacyScene.internal_note;
      delete legacyScene.internal_note;
      delete legacyScene.preparation_text;
      delete legacyScene.scene_code;
      delete legacyScene.repeat_scope;
      delete legacyScene.media;
      delete legacyScene.shot_type;
      return legacyScene;
    })).select("*");
    warnings.push("DB 마이그레이션이 필요합니다. 준비사항과 새 타임테이블 필드는 이전 형식으로 저장되었습니다.");
  }
  if (scenesResult.error) {
    await db.from("conti_runs").delete().eq("id", run.id);
    throw new Error("콘티 장면을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
  if (run.hospital_id && run.workflow_run_id) await syncAfterDocumentSave(db, { clientId: run.hospital_id, workflowRunId: run.workflow_run_id });
  return { ok: true, run: { ...run, hospital_name: hospitalName }, groups: groupsResult.data ?? [], scenes: scenesResult.data ?? [], shootDays, spaceMatchStats: generated.spaceMatchStats, warnings };
}

const BLANK_FIELD_SOURCES = { name: "blank", space_text: "blank", minutes: "blank", keyword: "blank", description: "blank", people_text: "blank", patient_role_text: "blank", note: "blank", preparation_text: "blank" };
const EDITABLE_FIELDS = ["name", "space_text", "minutes", "fixed_time_text", "keyword", "description", "people_text", "patient_role_text", "preparation_text", "note"] as const;

async function insertCanonicalContiScene(row: Record<string, unknown>): Promise<Record<string, unknown>> {
  const db = getSupabaseAdmin();
  let compatibleRow = row;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const result = await db.from("conti_scenes").insert(compatibleRow).select("*").single();
    if (!result.error && result.data) return result.data as Record<string, unknown>;
    const next = removeUnsupportedContiSceneColumn(compatibleRow, result.error);
    if (!next) throw new Error(result.error?.message ?? "장면 저장 실패");
    compatibleRow = next;
  }
  throw new Error("장면 저장에 필요한 DB 컬럼을 확인하지 못했습니다.");
}

export async function addCanonicalContiScene(
  runId: string,
  groupId?: string | null,
  suggested?: Omit<ContiSceneRecommendation, "id" | "reason"> | null,
) {
  const db = getSupabaseAdmin();
  const existing = await db.from("conti_scenes").select("sort").eq("run_id", runId).order("sort", { ascending: false }).limit(1);
  if (existing.error) throw new Error(existing.error.message);
  const sort = (existing.data?.[0]?.sort ?? -1) + 1;
  const source = suggested?.source === "default" ? "template" : suggested ? "ai" : "blank";
  const fieldSources = suggested ? Object.fromEntries(Object.keys(BLANK_FIELD_SOURCES).map((key) => [key, key === "note" ? "blank" : source])) : BLANK_FIELD_SOURCES;
  let resolvedGroupId = groupId ?? null;
  if (suggested) {
    const requestedGroupName = suggested.openingOrder !== undefined ? "단체" : suggested.groupName.trim();
    if (requestedGroupName) resolvedGroupId = String((await ensureCanonicalContiGroup(runId, requestedGroupName)).id);
  }
  return insertCanonicalContiScene({
    run_id: runId, group_id: resolvedGroupId, sort, scene_code: `S${sort + 1}`,
    name: suggested?.name ?? "", space_text: suggested?.spaceText ?? "", minutes: suggested?.minutes ?? null,
    keyword: suggested?.keyword ?? "", description: suggested?.description ?? "", procedures: [],
    people_text: suggested?.peopleText ?? "", patient_role_text: suggested?.patientRoleText ?? "",
    preparation_text: suggested?.preparationText ?? "", note: "", template_id: null,
    repeat_scope: "once", media: suggested?.media ?? "photo",
    shot_type: inferContiShotType({ name: suggested?.name, groupName: suggested?.groupName }),
    field_sources: fieldSources,
  });
}

export async function updateCanonicalContiScene(sceneId: string, patch: { baseUpdatedAt?: unknown; fields?: Record<string, unknown>; sort?: number; group_id?: unknown; procedures?: unknown[]; completed?: boolean; media?: unknown; shot_type?: unknown; shoot_day_id?: unknown }) {
  const db = getSupabaseAdmin();
  if (patch.baseUpdatedAt !== undefined && !isContiTimestamp(patch.baseUpdatedAt)) throw new ContiSceneRequestError("마지막 수정 시각이 올바르지 않습니다.", 400);
  const existing = await db.from("conti_scenes").select("field_sources,updated_at,run_id,name,group_id").eq("id", sceneId).maybeSingle();
  if (existing.error) throw new Error(existing.error.message);
  if (!existing.data) throw new Error("장면을 찾을 수 없습니다.");
  const update: Record<string, unknown> = {};
  if (patch.fields && typeof patch.fields === "object") {
    const sources = { ...(existing.data.field_sources as Record<string, unknown>) };
    for (const [key, value] of Object.entries(patch.fields)) {
      if (!EDITABLE_FIELDS.includes(key as (typeof EDITABLE_FIELDS)[number])) continue;
      update[key] = value;
      sources[key] = "user";
    }
    update.field_sources = sources;
  }
  if (patch.shoot_day_id !== undefined) {
    if (patch.shoot_day_id !== null) {
      if (!isContiUuid(patch.shoot_day_id)) throw new ContiSceneRequestError("올바른 촬영일을 선택해 주세요.", 400);
      const day = await db.from("conti_shoot_days").select("id").eq("id", patch.shoot_day_id).eq("run_id", existing.data.run_id).maybeSingle();
      if (day.error) throw new Error(day.error.message);
      if (!day.data) throw new ContiSceneRequestError("이 콘티의 촬영일을 선택해 주세요.", 400);
    }
    update.shoot_day_id = patch.shoot_day_id;
  }
  if (typeof patch.sort === "number") update.sort = patch.sort;
  if (patch.group_id !== undefined) update.group_id = patch.group_id;
  if (Array.isArray(patch.procedures)) update.procedures = patch.procedures;
  if (typeof patch.completed === "boolean") update.completed = patch.completed;
  if (["photo", "video", "photo_video", "none"].includes(String(patch.media))) update.media = patch.media;
  if (patch.shot_type === null || isContiShotType(patch.shot_type)) update.shot_type = patch.shot_type;
  else if (typeof update.name === "string" || patch.group_id !== undefined) {
    const groupId = patch.group_id !== undefined ? patch.group_id : existing.data.group_id;
    let groupName: string | undefined;
    if (groupId) {
      if (!isContiUuid(groupId)) throw new ContiSceneRequestError("올바른 구분을 선택해 주세요.", 400);
      const group = await db.from("conti_groups").select("name").eq("id", groupId).eq("run_id", existing.data.run_id).maybeSingle();
      if (group.error) throw new Error(group.error.message);
      if (!group.data) throw new ContiSceneRequestError("이 콘티에 속한 구분을 선택해 주세요.", 400);
      groupName = group.data.name;
    }
    update.shot_type = automaticContiShotType({ name: typeof update.name === "string" ? update.name : existing.data.name, groupName });
  }
  if (!Object.keys(update).length) throw new Error("수정할 내용이 없습니다.");
  const baseUpdatedAt = patch.baseUpdatedAt ?? existing.data.updated_at;
  const save = (values: Record<string, unknown>) => db.from("conti_scenes").update(values).eq("id", sceneId).eq("updated_at", baseUpdatedAt).select("*").maybeSingle();
  let result = await save(update);
  if (patch.shot_type === undefined && result.error && Object.hasOwn(update, "shot_type")) {
    const compatible = removeUnsupportedContiSceneColumn(update, result.error);
    if (compatible && !Object.hasOwn(compatible, "shot_type")) result = await save(compatible);
  }
  if (result.error) throw new Error(result.error.message);
  if (!result.data) throw new ContiSceneRequestError(CONTI_SCENE_CONFLICT, 409);
  return result.data as Record<string, unknown>;
}

export async function deleteCanonicalContiScene(sceneId: string, baseUpdatedAt?: unknown) {
  const db = getSupabaseAdmin();
  const query = db.from("conti_scenes").delete().eq("id", sceneId);
  if (baseUpdatedAt === undefined) {
    const result = await query;
    if (result.error) throw new Error(result.error.message);
    return;
  }
  if (!isContiTimestamp(baseUpdatedAt)) throw new ContiSceneRequestError("마지막 수정 시각이 올바르지 않습니다.", 400);
  const result = await query.eq("updated_at", baseUpdatedAt).select("id").maybeSingle();
  if (result.error) throw new Error(result.error.message);
  if (!result.data) throw new ContiSceneRequestError(CONTI_SCENE_CONFLICT, 409);
}

export async function updateCanonicalContiRun(
  runId: string,
  patch: { studioState?: ContiStudioState; hospitalId?: string | null; workflowRunId?: string | null; doctors?: ContiDoctorInput[] },
) {
  const db = getSupabaseAdmin();
  const update: Record<string, unknown> = {};
  if (patch.studioState) update.studio_state = normalizeContiStudioState(patch.studioState);
  const ownerRequested = patch.hospitalId !== undefined || patch.workflowRunId !== undefined;
  const current = ownerRequested
    ? await db.from("conti_runs").select("*").eq("id", runId).maybeSingle()
    : null;
  if (current) {
    if (current.error) throw new Error(current.error.message);
    if (!current.data) throw new Error("콘티를 찾을 수 없습니다.");
    const link = await resolveProjectDocumentLink(db, {
      hospitalName: current.data.hospital_name,
      requestedClientId: patch.hospitalId, requestedRunId: patch.workflowRunId,
      current: { clientId: current.data.hospital_id, workflowRunId: current.data.workflow_run_id },
    });
    update.hospital_id = link.clientId;
    update.workflow_run_id = link.workflowRunId;
  }
  if (patch.doctors !== undefined) { update.doctors = patch.doctors; update.doctor_count = patch.doctors.length; }
  if (!Object.keys(update).length) throw new Error("수정할 콘티 정보가 없습니다.");
  let query = db.from("conti_runs").update(update).eq("id", runId);
  if (current?.data) {
    query = current.data.hospital_id ? query.eq("hospital_id", current.data.hospital_id) : query.is("hospital_id", null);
    query = current.data.workflow_run_id ? query.eq("workflow_run_id", current.data.workflow_run_id) : query.is("workflow_run_id", null);
  }
  const result = await query.select("*").single();
  if (result.error || !result.data) {
    if (isMissingV2Column(result.error)) throw new Error("Conti Studio DB 마이그레이션이 필요합니다.");
    throw new Error(result.error?.message ?? "콘티 저장에 실패했습니다.");
  }
  return result.data as Record<string, unknown>;
}

export async function duplicateCanonicalContiScene(sceneId: string) {
  const db = getSupabaseAdmin();
  const sourceResult = await db.from("conti_scenes").select("*").eq("id", sceneId).maybeSingle();
  if (sourceResult.error) throw new Error(sourceResult.error.message);
  if (!sourceResult.data) throw new Error("복제할 장면을 찾을 수 없습니다.");
  const source = sourceResult.data as Record<string, unknown>;
  const lastResult = await db.from("conti_scenes").select("sort").eq("run_id", source.run_id).order("sort", { ascending: false }).limit(1);
  if (lastResult.error) throw new Error(lastResult.error.message);
  const insert = {
    run_id: source.run_id,
    group_id: source.group_id ?? null,
    sort: Number(lastResult.data?.[0]?.sort ?? -1) + 1,
    scene_code: `S${Number(lastResult.data?.[0]?.sort ?? -1) + 2}`,
    name: source.name ?? "",
    space_text: source.space_text ?? "",
    minutes: source.minutes ?? null,
    keyword: source.keyword ?? "",
    description: source.description ?? "",
    procedures: source.procedures ?? [],
    people_text: source.people_text ?? "",
    patient_role_text: source.patient_role_text ?? "",
    preparation_text: source.preparation_text ?? "",
    note: source.note ?? "",
    ...(source.fixed_time_text != null ? { fixed_time_text: source.fixed_time_text } : {}),
    ...(source.shoot_day_id != null ? { shoot_day_id: source.shoot_day_id } : {}),
    ...(source.internal_note ? { internal_note: source.internal_note } : {}),
    template_id: source.template_id ?? null,
    field_sources: source.field_sources ?? {},
    completed: false,
    repeat_scope: source.repeat_scope ?? "once",
    media: source.media ?? "photo",
    shot_type: source.shot_type ?? null,
  };
  return insertCanonicalContiScene(insert);
}

export async function reorderCanonicalContiScenes(runId: string, orderedSceneIds: string[]) {
  const current = await getSupabaseAdmin().from("conti_scenes").select("id,updated_at").eq("run_id", runId);
  if (current.error) throw new Error(current.error.message);
  const versions = new Map((current.data ?? []).map((scene) => [scene.id, scene.updated_at]));
  if (versions.size !== orderedSceneIds.length || new Set(orderedSceneIds).size !== versions.size || orderedSceneIds.some((id) => !versions.has(id))) {
    throw new ContiSceneRequestError(CONTI_SCENE_CONFLICT, 409);
  }
  if (!orderedSceneIds.length) return [];
  const result = await applyContiSceneChanges({ runId, order: orderedSceneIds.map((id) => ({ id, baseUpdatedAt: versions.get(id) })) });
  return result.scenes.map(({ id, sort, updated_at }) => ({ id, sort, updated_at }));
}

export async function cloneCanonicalConti(runId: string): Promise<CanonicalContiPayload> {
  const source = await getCanonicalConti(runId);
  const db = getSupabaseAdmin();
  const sourceRun = source.run;
  const sourceStudioState = normalizeContiStudioState(sourceRun.studio_state);
  const cloneStudioState: ContiStudioState = {
    ...createDefaultContiStudioState(),
    fieldCardSize: sourceStudioState.fieldCardSize,
    extraChecklistItems: sourceStudioState.extraChecklistItems,
    importTitle: sourceStudioState.importTitle,
  };
  const runFields = {
    hospital_id: sourceRun.hospital_id ?? null,
    specialty: sourceRun.specialty ?? "",
    doctor_count: sourceRun.doctor_count ?? 1,
    doctors: sourceRun.doctors ?? [],
    staff_flags: sourceRun.staff_flags ?? {},
    harmony: Boolean(sourceRun.harmony),
    checked: sourceRun.checked ?? {},
    workflow_run_id: sourceRun.workflow_run_id ?? null,
    other_staff_role: sourceRun.other_staff_role ?? "",
    custom_items: sourceRun.custom_items ?? [],
    studio_state: cloneStudioState,
    ...(sourceRun.hospital_name ? { hospital_name: sourceRun.hospital_name } : {}),
    ...Object.fromEntries(["source_info", "staff", "profile_outfits"].filter((key) => sourceRun[key] !== undefined).map((key) => [key, sourceRun[key]])),
  };
  const runResult = await db.from("conti_runs").insert(runFields).select("*").single();
  if (runResult.error || !runResult.data) {
    if (isMissingV2Column(runResult.error)) throw new Error("Conti Studio DB 마이그레이션이 필요합니다.");
    throw new Error(runResult.error?.message ?? "콘티 복제에 실패했습니다.");
  }
  const newRun = runResult.data as Record<string, unknown>;

  try {
    const newDays = await persistContiShootDays(String(newRun.id), source.shootDays ?? [], cloneStudioState);
    const newDayIds = new Map((source.shootDays ?? []).map((day, index) => [day.id, newDays[index]?.id]));
    const sortedGroups = [...source.groups].sort((left, right) => Number(left.sort ?? 0) - Number(right.sort ?? 0));
    const groupsResult = sortedGroups.length
      ? await db.from("conti_groups").insert(sortedGroups.map((group) => ({ run_id: newRun.id, name: group.name ?? "", color: group.color ?? "", sort: group.sort ?? 0 }))).select("*")
      : { data: [], error: null };
    if (groupsResult.error) throw new Error(groupsResult.error.message);
    const newGroups = (groupsResult.data ?? []) as Array<Record<string, unknown>>;
    const sourceGroupBySort = new Map(sortedGroups.map((group) => [Number(group.sort ?? 0), String(group.id)]));
    const newGroupIdBySourceId = new Map<string, unknown>();
    for (const group of newGroups) {
      const sourceId = sourceGroupBySort.get(Number(group.sort ?? 0));
      if (sourceId) newGroupIdBySourceId.set(sourceId, group.id);
    }

    const sortedScenes = [...source.scenes].sort((left, right) => Number(left.sort ?? 0) - Number(right.sort ?? 0));
    const sceneRows = sortedScenes.map((scene) => ({
      run_id: newRun.id,
      group_id: scene.group_id ? newGroupIdBySourceId.get(String(scene.group_id)) ?? null : null,
      sort: scene.sort ?? 0,
      scene_code: scene.scene_code ?? `S${Number(scene.sort ?? 0) + 1}`,
      name: scene.name ?? "",
      space_text: scene.space_text ?? "",
      minutes: scene.minutes ?? null,
      keyword: scene.keyword ?? "",
      description: scene.description ?? "",
      procedures: scene.procedures ?? [],
      people_text: scene.people_text ?? "",
      patient_role_text: scene.patient_role_text ?? "",
      preparation_text: scene.preparation_text ?? "",
      note: scene.note ?? "",
      ...(scene.fixed_time_text != null ? { fixed_time_text: scene.fixed_time_text } : {}),
      ...(scene.shoot_day_id != null ? { shoot_day_id: newDayIds.get(String(scene.shoot_day_id)) ?? null } : {}),
      ...(scene.internal_note ? { internal_note: scene.internal_note } : {}),
      template_id: scene.template_id ?? null,
      field_sources: scene.field_sources ?? {},
      completed: false,
      repeat_scope: scene.repeat_scope ?? "once",
      media: scene.media ?? "photo",
      shot_type: scene.shot_type ?? inferContiShotType({ name: String(scene.name ?? "") }),
    }));
    const scenesResult = sceneRows.length ? await db.from("conti_scenes").insert(sceneRows).select("*") : { data: [], error: null };
    if (scenesResult.error) throw new Error(scenesResult.error.message);
    const newScenes = (scenesResult.data ?? []) as Array<Record<string, unknown>>;

    const sortedNewScenes = [...newScenes].sort((left, right) => Number(left.sort ?? 0) - Number(right.sort ?? 0));
    sortedScenes.forEach((scene, index) => {
      const meta = sourceStudioState.sceneMeta[String(scene.id)];
      const newSceneId = sortedNewScenes[index]?.id;
      if (meta && newSceneId) cloneStudioState.sceneMeta[String(newSceneId)] = meta;
    });
    if (newDays.length || Object.keys(cloneStudioState.sceneMeta).length) await updateCanonicalContiRun(String(newRun.id), { studioState: cloneStudioState });

    return getCanonicalConti(String(newRun.id));
  } catch (error) {
    await db.from("conti_runs").delete().eq("id", newRun.id);
    throw error;
  }
}

function durationMinutes(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.round(value));
  const match = String(value ?? "").match(/\d+/);
  return match ? Number(match[0]) : null;
}

export async function importCanonicalConti(source: ImportCanonicalContiInput): Promise<CanonicalContiPayload> {
  const excel = source.excel;
  const legacyRows = Array.isArray(source.conti) ? source.conti : [];
  if (!(excel?.conti.length || legacyRows.length)) throw new Error("가져올 콘티 장면이 없습니다.");
  const db = getSupabaseAdmin();
  const studioState = createDefaultContiStudioState();
  if (excel) {
    studioState.importTitle = source.title?.trim().slice(0, 240);
    excel.checklist.forEach((item, index) => {
      const id = item.derived ? createChecklistItemId(item.item) : `imported-${index + 1}`;
      if (!item.derived) studioState.extraChecklistItems.push({ id, label: item.item, ...(item.notes ? { notes: item.notes } : {}) });
      if (item.completed) studioState.checklistCompleted[id] = true;
      if (item.assignee) studioState.checklistAssignees[id] = item.assignee;
    });
    studioState.shootSetup.hasVideo = excel.conti.some((scene) => scene.media === "video" || scene.media === "photo_video");
  } else {
    studioState.extraChecklistItems = (source.checklist ?? []).map((item, index) => ({
      id: `imported-${index + 1}`,
      label: String(item.item ?? item.label ?? "").trim(),
      ...(String(item.notes ?? "").trim() ? { notes: String(item.notes).trim() } : {}),
    })).filter((item) => item.label);
  }
  const firstScheduleTime = String(source.schedule?.[0]?.time ?? "").match(/([01]\d|2[0-3]):[0-5]\d/)?.[0];
  if (firstScheduleTime) studioState.scheduleStartTime = firstScheduleTime;

  const runResult = await db.from("conti_runs").insert({
    hospital_id: source.hospitalId ?? null,
    specialty: "imported",
    ...(!source.hospitalId && excel?.hospitalName ? { hospital_name: excel.hospitalName } : {}),
    doctor_count: 1,
    doctors: [],
    staff_flags: {},
    harmony: false,
    checked: {},
    workflow_run_id: source.workflowRunId ?? null,
    other_staff_role: "",
    custom_items: [],
    studio_state: studioState,
  }).select("*").single();
  if (runResult.error || !runResult.data) {
    if (isMissingV2Column(runResult.error)) throw new Error("Conti Studio DB 마이그레이션이 필요합니다.");
    throw new Error(runResult.error?.message ?? "가져온 콘티를 저장하지 못했습니다.");
  }
  const run = runResult.data as Record<string, unknown>;
  try {
    const dayLabels = [...new Set((excel?.conti ?? []).map((scene) => scene.shoot_day.trim()).filter(Boolean))];
    const shootDays = await persistContiShootDays(String(run.id), dayLabels.map(parseExcelShootDay), studioState);
    const dayByLabel = new Map(shootDays.map((day) => [day.label, day.id]));
    const groupNames = excel ? [...new Set(excel.conti.map((scene) => scene.group).filter(Boolean))] : ["가져온 콘티"];
    const groupResult = groupNames.length
      ? await db.from("conti_groups").insert(groupNames.map((name, sort) => ({
        run_id: run.id, name, sort, ...(excel ? { color: CONTI_GROUP_COLORS[sort % CONTI_GROUP_COLORS.length] } : {}),
      }))).select("id,name")
      : { data: [], error: null };
    if (groupResult.error) throw new Error(groupResult.error.message);
    const groupIds = new Map((groupResult.data ?? []).map((group) => [group.name, group.id]));
    const baseScene = { run_id: run.id, procedures: [], template_id: null, completed: false, repeat_scope: "once" };
    const sceneRows: Array<Record<string, unknown>> = excel ? excel.conti.map(({ group, extra, minutesWith, shoot_day, ...scene }, sort) => ({
      ...baseScene,
      ...scene,
      group_id: groupIds.get(group) ?? null,
      ...(shootDays.length ? { shoot_day_id: dayByLabel.get(shoot_day.trim()) ?? null } : {}),
      sort,
      shot_type: automaticContiShotType({ name: scene.name, groupName: group }),
      field_sources: {
        ...Object.fromEntries(CONTI_EXCEL_COLUMNS.map(({ key }) => [key === "group" ? "group_id" : key === "shoot_day" ? "shoot_day_id" : key, "excel"])),
        origin: "excel",
        shot_type: "excel",
        ...(Object.keys(extra).length ? { extra } : {}),
        ...(minutesWith ? { minutes_with: minutesWith } : {}),
      },
    })) : legacyRows.map((row, sort) => ({
      ...baseScene,
      group_id: groupIds.get("가져온 콘티") ?? null,
      sort,
      scene_code: `S${sort + 1}`,
      name: String(row.category ?? row.name ?? `Scene ${sort + 1}`),
      space_text: String(row.location ?? row.space_text ?? ""),
      minutes: durationMinutes(row.duration ?? row.minutes),
      keyword: String(row.keyword ?? ""),
      description: String(row.description ?? ""),
      people_text: String(row.personnel ?? row.people_text ?? ""),
      patient_role_text: "",
      preparation_text: "",
      note: "",
      internal_note: String(row.notes ?? row.note ?? ""),
      media: "photo",
      shot_type: inferContiShotType({ name: String(row.category ?? row.name ?? ""), groupName: "가져온 콘티" }),
      field_sources: { name: "user", space_text: "user", minutes: "user", keyword: "user", description: "user", people_text: "user", patient_role_text: "blank", preparation_text: "blank", note: "blank" },
    }));
    let scenesResult = await db.from("conti_scenes").insert(sceneRows).select("*");
    if (!excel && isMissingV2Column(scenesResult.error) && /internal_note/.test(scenesResult.error?.message ?? "")) {
      const compatible = sceneRows.map(({ internal_note, ...scene }) => ({ ...scene, note: internal_note ?? "" }));
      scenesResult = await db.from("conti_scenes").insert(compatible).select("*");
    }
    if (scenesResult.error) throw new Error(scenesResult.error.message);
    const scenes = (scenesResult.data ?? []) as Array<Record<string, unknown>>;
    legacyRows.forEach((row, index) => {
      const angle = String(row.cameraAngle ?? row.camera_angle ?? "").trim();
      const sceneId = scenes.find((scene) => Number(scene.sort) === index)?.id;
      if (angle && sceneId) studioState.sceneMeta[String(sceneId)] = { cameraAngle: angle };
    });
    if (shootDays.length || Object.keys(studioState.sceneMeta).length) await updateCanonicalContiRun(String(run.id), { studioState });
    if (typeof run.hospital_id === "string" && typeof run.workflow_run_id === "string") {
      await syncAfterDocumentSave(db, { clientId: run.hospital_id, workflowRunId: run.workflow_run_id });
    }
    return getCanonicalConti(String(run.id));
  } catch (error) {
    await db.from("conti_runs").delete().eq("id", run.id);
    throw error;
  }
}
