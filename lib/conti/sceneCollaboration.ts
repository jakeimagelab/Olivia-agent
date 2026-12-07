import { getSupabaseAdmin } from "@/lib/supabase";
import type { ContiSceneRow } from "@/components/conti/v2/types";
import {
  CONTI_SCENE_CONFLICT, HOSPITAL_SCENE_FIELDS,
  type ContiSceneVersion, type HospitalScene, type HospitalSceneFields,
} from "@/lib/conti/hospitalSceneFields";

const MAX_CHANGES = 3000;

export class ContiSceneRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export function isContiUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function isContiTimestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalid(message: string): never {
  throw new ContiSceneRequestError(message, 400);
}

function parseVersion(row: Record<string, unknown>): ContiSceneVersion {
  if (!isContiUuid(row.id) || !isContiTimestamp(row.baseUpdatedAt)) invalid("장면 ID와 마지막 수정 시각이 필요합니다.");
  return { id: row.id.toLowerCase(), baseUpdatedAt: row.baseUpdatedAt };
}

type HospitalScenePatch = ContiSceneVersion & { fields: HospitalSceneFields | { delete_requested: true } };
const hospitalFields = new Map<string, (typeof HOSPITAL_SCENE_FIELDS)[number]>(HOSPITAL_SCENE_FIELDS.map((column) => [column.field, column]));

function parseHospitalFields(row: Record<string, unknown>): HospitalSceneFields {
  const parsed: HospitalSceneFields = {};
  for (const [key, value] of Object.entries(row)) {
    const column = hospitalFields.get(key);
    if (!column) invalid(`병원 링크에서 수정할 수 없는 장면 항목입니다. (${key})`);
    if (column.field === "minutes") {
      if (value !== null && (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 2147483647)) invalid("'분'은 0 이상의 정수로 입력해 주세요.");
      parsed.minutes = value as number | null;
    } else {
      if (typeof value !== "string" || value.length > column.limit || value.includes("\u0000")) invalid(`${column.label}에 ${column.limit}자 이하의 텍스트를 입력해 주세요.`);
      parsed[column.field] = value;
    }
  }
  return parsed;
}

export function parseHospitalScenePatches(value: unknown): HospitalScenePatch[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_CHANGES) invalid("수정할 장면 목록을 확인해 주세요.");
  const unique = new Set<string>();
  return value.map((row) => {
    if (!isRecord(row)) invalid("수정할 장면 정보가 올바르지 않습니다.");
    const { id, baseUpdatedAt, ...fields } = row;
    const version = parseVersion({ id, baseUpdatedAt });
    if (unique.has(version.id) || !Object.keys(fields).length) invalid("장면마다 수정할 값을 한 번씩 보내 주세요.");
    unique.add(version.id);
    return { ...version, fields: parseHospitalFields(fields) };
  });
}

export function parseHospitalSceneAddition(body: Record<string, unknown>): HospitalSceneFields {
  const fields = parseHospitalFields(body);
  const name = fields.name?.trim();
  if (!name) invalid("새 장면 이름을 입력해 주세요.");
  return { ...fields, name };
}

export function parseHospitalDeleteRequest(body: Record<string, unknown>): HospitalScenePatch {
  if (Object.keys(body).some((key) => key !== "id" && key !== "baseUpdatedAt")) invalid("삭제 요청에는 장면 ID와 마지막 수정 시각만 보내 주세요.");
  return { ...parseVersion(body), fields: { delete_requested: true } };
}

export function parseContiSceneOrder(value: unknown): ContiSceneVersion[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_CHANGES) invalid("올바른 장면 순서가 필요합니다.");
  const unique = new Set<string>();
  return value.map((entry) => {
    if (!isRecord(entry) || Object.keys(entry).some((key) => key !== "id" && key !== "baseUpdatedAt")) invalid("장면 ID와 마지막 수정 시각이 필요합니다.");
    const version = parseVersion(entry);
    if (unique.has(version.id)) invalid("같은 장면을 순서 목록에 두 번 넣을 수 없습니다.");
    unique.add(version.id);
    return version;
  });
}

export function toHospitalScene(scene: ContiSceneRow): HospitalScene {
  return {
    id: scene.id, group_id: scene.group_id, scene_code: scene.scene_code, sort: scene.sort,
    updated_at: scene.updated_at, shoot_day_id: scene.shoot_day_id, repeat_scope: scene.repeat_scope, media: scene.media, completed: scene.completed,
    delete_requested: scene.delete_requested, name: scene.name, fixed_time_text: scene.fixed_time_text,
    minutes: scene.minutes, description: scene.description, space_text: scene.space_text,
    people_text: scene.people_text, patient_role_text: scene.patient_role_text,
    preparation_text: scene.preparation_text,
    note: scene.internal_note === undefined || !["excel", "hospital", "user"].includes(String(scene.field_sources?.note)) ? "" : scene.note,
    minutesWith: scene.field_sources?.minutes_with,
  };
}

type SceneChangeResult = { editedAt: string; scenes: ContiSceneRow[] };

export async function applyContiSceneChanges(input: {
  runId: string;
  shareId?: string;
  patches?: HospitalScenePatch[];
  newScene?: HospitalSceneFields;
  order?: ContiSceneVersion[];
}): Promise<SceneChangeResult> {
  const result = await getSupabaseAdmin().rpc("apply_conti_scene_changes", {
    target_run: input.runId,
    share_id: input.shareId ?? null,
    changes: input.patches ?? [],
    new_scene: input.newScene ?? null,
    scene_order: input.order ?? null,
  });
  if (result.error) {
    if (result.error.code === "PT409") throw new ContiSceneRequestError(CONTI_SCENE_CONFLICT, 409);
    if (result.error.code === "PT403") throw new ContiSceneRequestError("이 링크에는 작성 권한이 없습니다.", 403);
    if (result.error.code === "PT404") throw new ContiSceneRequestError("콘티 또는 장면을 찾지 못했습니다.", 404);
    console.error("[conti] scene changes failed", result.error.code);
    throw new ContiSceneRequestError("장면을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.", 500);
  }
  return result.data as SceneChangeResult;
}

type PendingEdit = { run_id: string; scene_id: string; fields: string[]; through: string };
export async function listPendingHospitalEdits(runIds: string[]): Promise<PendingEdit[]> {
  if (!runIds.length) return [];
  const result = await getSupabaseAdmin().rpc("conti_pending_hospital_edits", { run_ids: runIds });
  // The editor and older documents still open while the schema rollout is pending.
  if (result.error?.code === "PGRST202" || result.error?.code === "42883") return [];
  if (result.error) throw new Error("병원 수정 내역을 불러오지 못했습니다.");
  return (result.data ?? []) as PendingEdit[];
}

export async function reviewHospitalSceneEdits(sceneId: string, through: string): Promise<void> {
  const result = await getSupabaseAdmin().from("conti_scene_edits")
    .update({ reviewed_at: new Date().toISOString() })
    .eq("scene_id", sceneId).eq("editor", "hospital").is("reviewed_at", null).lte("created_at", through);
  if (result.error) throw new ContiSceneRequestError("병원 수정 확인을 저장하지 못했습니다.", 500);
}
