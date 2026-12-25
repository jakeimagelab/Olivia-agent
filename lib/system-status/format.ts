import { SYSTEM_STATUS_GROUP_LABELS } from "./messages";
import { SELF_CHECKED_IDS } from "./panelModel";
import { isSelfCheckProblem } from "./selfCheckReport";
import type { SystemStatusItem, SystemStatusReport } from "./types";

const GROUP_ORDER = ["cloud", "mac_studio", "database"] as const;
const LEVEL_ORDER: Record<SystemStatusItem["level"], number> = { error: 0, unknown: 1, warning: 2, ok: 3 };
const LEVEL_ICON: Record<SystemStatusItem["level"], string> = { error: "🔴", unknown: "⚪", warning: "🟠", ok: "🟢" };

export function formatSystemStatusForChat(report: SystemStatusReport): string {
  const lines = [
    report.issueCount === 0 ? "시스템 상태: 정상" : `시스템 상태: ${report.issueCount}개 항목 확인 필요`,
    report.summary,
  ];

  if (report.selfCheck) {
    lines.push("", "[맥스튜디오 점검]");
    for (const item of report.selfCheck.items) {
      lines.push(`${LEVEL_ICON[item.level]} ${item.label} · ${item.state}${item.reason ? ` — ${item.reason}` : ""}`);
      if (isSelfCheckProblem(item) && item.todo) lines.push(`할 일: ${item.todo.replace("[다시 연결]을 누르거나", '"NAS 다시 연결해줘"라고 말하거나')}`);
    }
  }

  const details = report.selfCheck ? report.items.filter(({ id }) => !SELF_CHECKED_IDS.has(id)) : report.items;
  for (const group of GROUP_ORDER) {
    const items = details
      .filter((item) => item.group === group)
      .sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
    if (!items.length) continue;
    lines.push("", `[${SYSTEM_STATUS_GROUP_LABELS[group]}]`);
    for (const item of items) {
      lines.push(`${LEVEL_ICON[item.level]} ${item.label} · ${item.state}${item.detail ? ` — ${item.detail}` : ""}`);
      if (item.level !== "ok" && item.remedy) lines.push(`조치: ${item.remedy}`);
    }
  }

  lines.push("", `점검 시각: ${new Date(report.checkedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", hour12: false })}`);
  return lines.join("\n");
}
