import type { ContiStudioDocument } from "@/components/conti/v2/types";
import { createChecklistItemId, type DerivedContiChecklistItem } from "@/lib/conti/deriveChecklist";
import type { DerivedContiScheduleRow } from "@/lib/conti/deriveSchedule";
import { formatShootDay } from "@/lib/conti/shootDays";
import { CONTI_GROUP_COLORS } from "@/lib/conti/departmentTaxonomy";

export interface ContiExportRow {
  no: string;
  group: string;
  groupColor?: string;
  scene: string;
  shootDay: string;
  shootingTime: string;
  minutes: number | "";
  media: string;
  keyword: string;
  description: string;
  location: string;
  people: string;
  patientRole: string;
  preparation: string;
  note: string;
  extra?: Record<string, string>;
  minutesWith?: string;
}

export interface ContiChecklistExportRow {
  completed: string;
  group: string;
  item: string;
  note: string;
  assignee: string;
}

export interface ContiScheduleExportRow {
  day: string;
  order: number;
  start: string;
  end: string;
  minutes: number;
  scene: string;
  content: string;
  makeup: string;
  people: string;
  location: string;
  note: string;
}

export interface ContiPersonalCompositionRow {
  order: number;
  scene: string;
  minutes: number;
  media: string;
}

export interface ContiExportModel {
  title: string;
  contiRows: ContiExportRow[];
  checklistRows: ContiChecklistExportRow[];
  excelChecklistRows: ContiChecklistExportRow[];
  scheduleRows: ContiScheduleExportRow[];
  personalComposition: ContiPersonalCompositionRow[];
  personalCompositionTotal: number;
}

export function mediaLabel(value: string | null | undefined): string {
  if (value === "none") return "—";
  if (value === "video") return "영상";
  return value === "photo_video" ? "사진 + 영상" : "사진";
}

export function sceneShootingTime(document: ContiStudioDocument, schedule: DerivedContiScheduleRow[], sceneId: string): string {
  const scene = document.scenes.find((item) => item.id === sceneId);
  if (!scene) return "";
  if (scene.fixed_time_text != null) return scene.fixed_time_text;
  const meta = document.studioState.sceneMeta[sceneId];
  if (meta && Object.prototype.hasOwnProperty.call(meta, "shootingTimeOverride")) return meta.shootingTimeOverride ?? "";
  if (scene.repeat_scope === "per_doctor") return "타임테이블에서 전개";
  const row = schedule.find((item) => item.sceneIds.includes(sceneId));
  return row?.startTime && row.endTime ? `${row.startTime}–${row.endTime}` : "";
}

function dayWithDate(row: DerivedContiScheduleRow): string {
  if (!row.date) return row.dayLabel || "";
  const parsed = new Date(`${row.date}T00:00:00+09:00`);
  const weekday = Number.isNaN(parsed.getTime()) ? "" : new Intl.DateTimeFormat("ko-KR", { weekday: "short", timeZone: "Asia/Seoul" }).format(parsed);
  return `${row.date}${weekday ? ` (${weekday})` : ""}`;
}

export function buildContiExportModel(input: {
  title: string;
  document: ContiStudioDocument;
  checklist: DerivedContiChecklistItem[];
  schedule: DerivedContiScheduleRow[];
}): ContiExportModel {
  const { title, document, checklist, schedule } = input;
  const groupById = new Map(document.groups.map((group, index) => [group.id, { name: group.name, color: group.color || CONTI_GROUP_COLORS[index % CONTI_GROUP_COLORS.length] }]));
  const dayLabels = new Map((document.shootDays ?? []).map((day) => [day.id, formatShootDay(day)]));
  const contiRows = document.scenes.map((scene, index): ContiExportRow => ({
    no: scene.scene_code || `S${index + 1}`,
    group: groupById.get(scene.group_id ?? "")?.name || "",
    groupColor: groupById.get(scene.group_id ?? "")?.color,
    scene: scene.name,
    shootDay: dayLabels.get(scene.shoot_day_id ?? "") ?? "",
    shootingTime: sceneShootingTime(document, schedule, scene.id),
    minutes: scene.minutes ?? "",
    media: scene.media === "none" && scene.field_sources?.media === "excel" ? "" : mediaLabel(scene.media),
    keyword: scene.keyword,
    description: scene.description,
    location: scene.space_text,
    people: scene.people_text,
    patientRole: scene.patient_role_text,
    preparation: scene.preparation_text,
    note: scene.internal_note === undefined ? "" : scene.note,
    extra: scene.field_sources?.extra,
    minutesWith: scene.minutes == null ? scene.field_sources?.minutes_with : undefined,
  }));
  const checklistRows = checklist.map((item): ContiChecklistExportRow => ({
    completed: item.completed ? "완료" : "미완료",
    group: item.linkedSceneIds.length ? "장면 준비" : "공통",
    item: item.label,
    note: item.notes || "",
    assignee: document.studioState.checklistAssignees[item.id] || "",
  }));
  const state = document.studioState;
  const explicitItems = state.extraChecklistItems ?? [];
  const explicitKeys = new Set(explicitItems.map((item) => createChecklistItemId(item.label)));
  const excelChecklistRows = [
    ...checklistRows.filter((row) => row.group === "장면 준비" && !explicitKeys.has(createChecklistItemId(row.item))),
    ...explicitItems.map((item) => ({
      completed: state.checklistCompleted[item.id] ? "완료" : "미완료",
      group: "공통",
      item: item.label,
      note: item.notes || "",
      assignee: state.checklistAssignees[item.id] || "",
    })),
  ];
  const scheduleRows = schedule.map((row): ContiScheduleExportRow => ({
    day: dayWithDate(row),
    order: row.order,
    start: row.startTime || "",
    end: row.endTime || "",
    minutes: row.minutes,
    scene: row.name,
    content: row.description,
    makeup: row.steps?.some((step) => step.name.includes("메이크업")) ? "병행" : "",
    people: row.doctorName || row.people || "",
    location: row.location,
    note: row.note,
  }));
  const personalSource = schedule.find((row) => row.type === "doctor" && row.steps?.length)?.steps ?? [];
  const personalComposition = personalSource.map((step, index): ContiPersonalCompositionRow => ({
    order: index + 1,
    scene: step.name,
    minutes: step.minutes,
    media: mediaLabel(step.media),
  }));
  return {
    title,
    contiRows,
    checklistRows,
    excelChecklistRows,
    scheduleRows,
    personalComposition,
    personalCompositionTotal: personalComposition.reduce((sum, row) => sum + row.minutes, 0),
  };
}
