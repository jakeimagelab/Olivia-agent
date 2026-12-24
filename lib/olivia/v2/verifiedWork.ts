import type { BridgeChatJob } from "@/lib/photo-bridge/chatPhotoTask";
import type { OliviaToolResult } from "./types";

type SavedAppointment = { id: string; date: string; time: string | null };

export type VerifiedWork =
  | { kind: "calendar"; appointments: SavedAppointment[]; failedCount: number }
  /** photoJob: 실제로 만든 Mac Studio 작업. 끝나면 같은 대화에 결과를 남긴다. */
  | { kind: "record"; summary: string; photoJob?: TrackedPhotoJob };

/** operation: 촬영 프로젝트 상태가 아니라 remote_jobs 한 건으로 끝나는 작업(RAW 매칭·리사이즈 등) */
export type TrackedPhotoJob = { id: string; task: Extract<BridgeChatJob["task"], "jpg-prep" | "classification"> | "operation"; label: string };

function object(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function appointment(value: unknown, verifiedId?: unknown): SavedAppointment[] {
  const { id = verifiedId, date, time } = object(value);
  if (typeof id !== "string" || !id || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  return [{ id, date, time: typeof time === "string" && /^\d{2}:\d{2}/.test(time) ? time.slice(0, 5) : null }];
}

const PHOTO_START_TOOLS: Record<string, Pick<TrackedPhotoJob, "task" | "label">> = {
  start_photo_source_prep: { task: "jpg-prep", label: "JPG 정리" },
  start_photo_scene_sort: { task: "classification", label: "사진 분류" },
  nas_backup_start_sort: { task: "classification", label: "사진 분류" },
  start_photo_raw_match: { task: "operation", label: "RAW 매칭" },
  start_photo_resize: { task: "operation", label: "리사이즈" },
  start_photo_ai_select: { task: "operation", label: "AI 셀렉" },
  start_photo_retouch: { task: "operation", label: "보정 분석" },
};

function photoJob(value: unknown): TrackedPhotoJob | undefined {
  const { id, task, label } = object(value);
  if (typeof id !== "string" || !id || typeof label !== "string") return;
  return task === "jpg-prep" || task === "classification" || task === "operation" ? { id, task, label } : undefined;
}

/** 이번 대화에서 만든 사진 작업만 모은다. */
export function trackedPhotoJobs(results: VerifiedWork[]): TrackedPhotoJob[] {
  const jobs = new Map(results.flatMap((work) => work.kind === "record" && work.photoJob ? [[work.photoJob.id, work.photoJob] as const] : []));
  return [...jobs.values()];
}

export function verifiedWorkFromTool(result: OliviaToolResult): VerifiedWork | undefined {
  if (result.verification?.executed !== true) return;
  const name = result.tool.replace(/^mcp_olivia_/, "").replaceAll(".", "_");
  const data = result.data ?? {};
  if (name === "calendar_add_bulk" && (result.verification.persisted || result.code === "PARTIAL_SUCCESS")) {
    const appointments = Array.isArray(data.created)
      ? data.created.flatMap((entry) => {
        const row = object(entry);
        return appointment(row.task, row.taskId);
      }) : [];
    const failedCount = Number.isSafeInteger(data.failedCount) ? Math.max(0, Number(data.failedCount)) : 0;
    return appointments.length ? { kind: "calendar", appointments, failedCount } : undefined;
  }
  if (!result.success || result.verification.persisted !== true) return;
  if (name === "calendar_add") {
    const appointments = appointment(data.task, data.taskId);
    return appointments.length ? { kind: "calendar", appointments, failedCount: 0 } : undefined;
  }
  const summary = typeof data.summary === "string" ? data.summary.trim() : "";
  if (!summary) return;
  const start = PHOTO_START_TOOLS[name];
  const job = start && data.alreadyFinished !== true
    ? photoJob({ ...start, id: start.task === "operation" ? data.jobId : data.projectId }) : undefined;
  return { kind: "record", summary, ...(job ? { photoJob: job } : {}) };
}

export function verifiedWorkFromMetadata(value: unknown): VerifiedWork[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): VerifiedWork[] => {
    const row = object(item);
    if (row.kind === "record" && typeof row.summary === "string" && row.summary.trim()) {
      const job = photoJob(row.photoJob);
      return [{ kind: "record", summary: row.summary, ...(job ? { photoJob: job } : {}) }];
    }
    if (row.kind !== "calendar" || !Array.isArray(row.appointments) || !Number.isSafeInteger(row.failedCount)) return [];
    const appointments = row.appointments.flatMap((entry) => appointment(entry));
    return appointments.length ? [{ kind: "calendar", appointments, failedCount: Math.max(0, Number(row.failedCount)) }] : [];
  });
}

export function summarizeVerifiedWork(results: VerifiedWork[]) {
  const appointments = new Map<string, SavedAppointment>();
  const reportedBatches = new Set<string>();
  const summaries = new Set<string>();
  let failedCount = 0;
  for (const result of results) {
    if (result.kind === "record") summaries.add(result.summary);
    else {
      for (const item of result.appointments) appointments.set(item.id, item);
      const batch = result.appointments.map(({ id }) => id).sort().join(",");
      if (!reportedBatches.has(batch)) {
        reportedBatches.add(batch);
        failedCount += result.failedCount;
      }
    }
  }
  const saved = [...appointments.values()].sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? ""));
  if (!saved.length) return [...summaries].join("\n");
  const sameMonth = new Set(saved.map(({ date }) => date.slice(0, 7))).size === 1;
  const dates = saved.map(({ date, time }) => {
    const [, month, day] = date.split("-");
    return `${sameMonth ? "" : `${Number(month)}월 `}${Number(day)}일${time ? ` ${time}` : ""}`;
  });
  const registered = `일정 ${saved.length}건 등록했어요 (${dates.join(", ")})`;
  return [registered, ...(failedCount ? [`일정 ${failedCount}건은 등록하지 못했어요.`] : []), ...summaries].join("\n");
}

export function verifiedWorkSummaryFromMetadata(metadata: unknown) {
  return summarizeVerifiedWork(verifiedWorkFromMetadata(object(metadata).verifiedWork));
}
