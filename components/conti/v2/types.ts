import type { ContiShootDay } from "@/lib/conti/shootDays";
import type { ContiStudioState } from "@/lib/conti/studioState";
import type { ContiShotType } from "@/lib/conti/shotType";

export interface ContiRunRow {
  id: string;
  hospital_id?: string | null;
  hospital_name?: string | null;
  workflow_run_id?: string | null;
  specialty?: string | null;
  doctor_count?: number | null;
  doctors?: ContiDoctor[];
  staff_flags?: Record<string, unknown>;
  harmony?: boolean;
  checked?: Record<string, string[]>;
  custom_items?: string[];
  studio_state?: unknown;
  created_at?: string;
  updated_at?: string;
}

export type ContiRepeatScope = "once" | "per_doctor" | "per_doctor_pair";
export type ContiMedia = "photo" | "video" | "photo_video" | "none";

export interface ContiFieldSources {
  [field: string]: string | Record<string, string> | undefined;
  extra?: Record<string, string>;
  minutes_with?: string;
}

export interface ContiDoctor {
  id: string;
  name: string;
  field?: string;
  surgeries: string[];
  note: string;
  day: string | null;
}

export interface ContiGroupRow {
  id: string;
  run_id: string;
  name: string;
  color?: string | null;
  sort: number;
}

export interface ContiSceneRow {
  id: string;
  run_id: string;
  group_id: string | null;
  sort: number;
  scene_code?: string | null;
  name: string;
  space_text: string;
  minutes: number | null;
  keyword: string;
  description: string;
  procedures: string[];
  people_text: string;
  patient_role_text: string;
  preparation_text: string;
  note: string;
  template_id: string | null;
  field_sources: ContiFieldSources;
  fixed_time_text?: string | null;
  shoot_day_id?: string | null;
  internal_note?: string | null;
  delete_requested?: boolean;
  updated_at?: string;
  last_edited_at?: string | null;
  last_edited_by?: "jake" | "hospital" | null;
  hospital_edit?: { fields: string[]; through: string };
  completed: boolean;
  repeat_scope?: ContiRepeatScope;
  media?: ContiMedia;
  shot_type?: ContiShotType | null;
}

export interface ContiStudioDocument {
  run: ContiRunRow;
  groups: ContiGroupRow[];
  scenes: ContiSceneRow[];
  studioState: ContiStudioState;
  shootDays?: ContiShootDay[];
}

export type ContiSaveStatus = "idle" | "dirty" | "saving" | "saved" | "failed";

export type ContiEditableSceneField =
  | "name"
  | "space_text"
  | "minutes"
  | "fixed_time_text"
  | "keyword"
  | "description"
  | "people_text"
  | "patient_role_text"
  | "preparation_text"
  | "note";
