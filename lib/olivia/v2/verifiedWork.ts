import type { OliviaToolResult } from "./types";

type SavedAppointment = { id: string; date: string; time: string | null };

export type VerifiedWork =
  | { kind: "calendar"; appointments: SavedAppointment[]; failedCount: number }
  | { kind: "record"; summary: string };

function object(value: unknown) {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function appointment(value: unknown, verifiedId?: unknown): SavedAppointment[] {
  const { id = verifiedId, date, time } = object(value);
  if (typeof id !== "string" || !id || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  return [{ id, date, time: typeof time === "string" && /^\d{2}:\d{2}/.test(time) ? time.slice(0, 5) : null }];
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
  return summary ? { kind: "record", summary } : undefined;
}

export function verifiedWorkFromMetadata(value: unknown): VerifiedWork[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): VerifiedWork[] => {
    const row = object(item);
    if (row.kind === "record" && typeof row.summary === "string" && row.summary.trim()) {
      return [{ kind: "record", summary: row.summary }];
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
