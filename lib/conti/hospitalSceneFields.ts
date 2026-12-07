import type { ContiSceneRow } from "@/components/conti/v2/types";

export const HOSPITAL_SCENE_FIELDS = [
  { field: "name", label: "장면", limit: 240 },
  { field: "fixed_time_text", label: "촬영시간", limit: 240 },
  { field: "minutes", label: "분" },
  { field: "description", label: "설명", limit: 2000, multiline: true },
  { field: "space_text", label: "장소", limit: 240 },
  { field: "people_text", label: "인물", limit: 500, multiline: true },
  { field: "patient_role_text", label: "환자 역할", limit: 500, multiline: true },
  { field: "preparation_text", label: "준비사항(병원요청)", limit: 1000, multiline: true },
  { field: "note", label: "촬영순서", limit: 1000, multiline: true },
] as const;

export const CONTI_SCENE_CONFLICT = "상대방이 먼저 고쳤습니다. 새로고침 후 다시 저장";

export type HospitalSceneField = (typeof HOSPITAL_SCENE_FIELDS)[number]["field"];
export type HospitalSceneFields = Partial<Pick<ContiSceneRow, HospitalSceneField>>;
export type ContiSceneVersion = { id: string; baseUpdatedAt: string };
export type HospitalScene = Pick<ContiSceneRow,
  HospitalSceneField | "id" | "group_id" | "scene_code" | "sort" | "updated_at" |
  "repeat_scope" | "media" | "completed" | "delete_requested" | "shoot_day_id"
> & { minutesWith?: string };
