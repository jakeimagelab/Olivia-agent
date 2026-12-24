import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getOrCreateAssistantConversation, saveAssistantMessage } from "@/lib/assistant/conversations/service";
import { isStalePending } from "@/lib/photo-storage/notificationPolicy";
import { shiftDailyWorkDate } from "./dailyWorkMemo";
import { dismissHomeItems, withoutDismissed } from "./homeDismissals";
import { buildOliviaRuntimeContext } from "./runtime/buildRuntimeContext";
import { findOverdueSchedules, setScheduleCompleted, type ScheduleTask } from "./scheduleCheck";

type Approval = { id: string; workflow_run_id: string | null; created_at: string };
type Mail = { id: string; created_at: string; updated_at: string | null; scheduled_at: string | null };
type ShootFolder = { project_name: string; created_at: string };

const kstDate = (value: string) => new Date(value).toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" });

/** 촬영 전에 만든 승인은 촬영일이 지나면 뜻이 없다. 촬영 뒤에 만든 승인은 30일을 기다린다. */
export function isExpiredApproval(approval: Approval, shootDate: string | null | undefined, today: string, now: number) {
  const day = shootDate?.slice(0, 10);
  return isStalePending(approval.created_at, now) || Boolean(day && day < today && kstDate(approval.created_at) <= day);
}

/** 30일 넘게 손대지 않은 메일. 앞으로 보내기로 예약한 메일은 뺀다. */
export function isStaleMail(mail: Mail, now: number) {
  return isStalePending(mail.updated_at ?? mail.created_at, now) && !(mail.scheduled_at && Date.parse(mail.scheduled_at) > now);
}

const plain = (value: string) => value.normalize("NFC").replace(/\([^)]*\)?/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** `1220_글로리의원`처럼 같은 날짜와 이름으로 들어온 촬영 폴더. 확실하지 않으면 undefined. */
export function findShootFolder(task: Pick<ScheduleTask, "title" | "date">, folders: ShootFolder[]): string | undefined {
  const title = plain(task.title);
  const subject = title.replace(/(?:사진|제품|프로필|인테리어)?촬영$/u, "");
  const matches = folders.filter(({ project_name, created_at }) => {
    const [, monthDay, rest] = /^(\d{4})[_\s-]+(.+)$/u.exec(project_name.normalize("NFC")) ?? [];
    if (!monthDay || monthDay !== task.date.slice(5, 10).replace("-", "")) return false;
    // 폴더 이름에는 해가 없어, 촬영 무렵에 들어온 폴더만 본다.
    const arrived = kstDate(created_at);
    if (arrived < task.date || arrived > shiftDailyWorkDate(task.date, 7)) return false;
    const name = plain(rest);
    return name.length >= 2 && title.includes(name) || subject.length >= 2 && name.startsWith(subject);
  });
  return matches.length === 1 ? matches[0].project_name : undefined;
}

async function tidyApprovals(db: SupabaseClient, today: string, now: number): Promise<string[]> {
  const { data, error } = await db.from("agent_approvals").select("id,workflow_run_id,created_at").eq("status", "pending")
    .order("created_at", { ascending: true }).limit(100);
  if (error) throw new Error(`승인 대기 조회 실패: ${error.message}`);
  const approvals = await withoutDismissed(db, "approval.expired", (data ?? []) as Approval[]);
  const runIds = [...new Set(approvals.flatMap(({ workflow_run_id }) => workflow_run_id ? [workflow_run_id] : []))];
  const runs = runIds.length ? await db.from("workflow_runs").select("id,shoot_date").in("id", runIds) : { data: [], error: null };
  if (runs.error) throw new Error(`촬영일 조회 실패: ${runs.error.message}`);
  const shootDates = new Map((runs.data ?? []).map(({ id, shoot_date }) => [String(id), shoot_date as string | null]));
  const expired = approvals.filter((approval) => isExpiredApproval(approval, shootDates.get(approval.workflow_run_id ?? ""), today, now));
  await dismissHomeItems(db, "approval.expired", expired.map(({ id }) => ({ id })), "system");
  return expired.map(({ id }) => id);
}

async function tidyMails(db: SupabaseClient, now: number): Promise<string[]> {
  const { data, error } = await db.from("mailing_queue").select("id,created_at,updated_at,scheduled_at").in("status", ["draft", "ready"])
    .order("created_at", { ascending: false }).limit(100);
  if (error) throw new Error(`발송 대기 메일 조회 실패: ${error.message}`);
  // [안 보냄]으로 이미 뺀 메일은 다시 세지 않는다.
  const waiting = await withoutDismissed(db, "mailing.not_sending", (data ?? []) as Mail[]);
  const stale = waiting.filter((mail) => isStaleMail(mail, now)).map(({ id, created_at, updated_at }) => ({ id, date: updated_at ?? created_at }));
  const fresh = await withoutDismissed(db, "mailing.stale", stale);
  await dismissHomeItems(db, "mailing.stale", fresh, "system");
  return fresh.map(({ id }) => id);
}

async function tidyShoots(db: SupabaseClient, today: string, now: number): Promise<Array<{ id: string; title: string; folder: string }>> {
  const overdue = (await findOverdueSchedules(db, today, now) as Array<ScheduleTask & { category?: string | null }>)
    .filter(({ category }) => category === "shooting");
  if (!overdue.length) return [];
  const { data, error } = await db.from("photo_storage_projects").select("project_name,created_at")
    .gte("created_at", new Date(now - 10 * 86_400_000).toISOString()).limit(200);
  if (error) throw new Error(`촬영 폴더 조회 실패: ${error.message}`);
  const matched = overdue.flatMap((task) => {
    const folder = findShootFolder(task, (data ?? []) as ShootFolder[]);
    return folder ? [{ id: task.id, title: task.title, folder }] : [];
  });
  const done: typeof matched = [];
  for (const task of matched) {
    // 한 폴더에 일정이 둘 이상 맞으면 어느 쪽인지 알 수 없어 그대로 묻는다.
    if (matched.filter(({ folder }) => folder === task.folder).length > 1) continue;
    if (await setScheduleCompleted(db, task.id, true)) done.push(task);
  }
  return done;
}

/**
 * 근거가 분명한 항목만 대표님 확인에서 뺀다. 승인하거나 메일을 보내지 않고, 뺀 것은 채팅에 한 줄로 알린다.
 * 뺀 항목 수를 돌려준다.
 */
export async function tidyHomeConfirmations(db: SupabaseClient, ownerId: string, at = new Date()): Promise<number> {
  const today = buildOliviaRuntimeContext(at).todayISO;
  const now = at.getTime();
  const settle = <T,>(work: Promise<T[]>) => work.catch((error): T[] => { console.error("[home-tidy] 자동 정리 실패", error); return []; });
  const [approvals, mails, shoots] = await Promise.all([
    settle(tidyApprovals(db, today, now)), settle(tidyMails(db, now)), settle(tidyShoots(db, today, now)),
  ]);
  const count = approvals.length + mails.length + shoots.length;
  if (!count) return 0;
  const removed = [approvals.length ? `지난 승인 ${approvals.length}건` : "", mails.length ? `오래된 메일 ${mails.length}건` : ""].filter(Boolean).join(", ");
  const text = [
    ...shoots.map(({ title, folder }) => `✓ ${title} — 촬영 폴더(${folder})가 들어와 있어서 완료로 체크했어요.`),
    removed ? `${removed}을 확인 목록에서 뺐어요. 승인하거나 보내지는 않았어요.` : "",
  ].filter(Boolean).join("\n");
  const key = createHash("sha256").update([...approvals, ...mails, ...shoots.map(({ id }) => id)].sort().join()).digest("hex").slice(0, 24);
  const conversation = await getOrCreateAssistantConversation(db, ownerId);
  await saveAssistantMessage(db, {
    ownerId, conversationId: conversation.id, role: "assistant", channel: "web", content: text,
    externalMessageId: `home-tidy:${today}:${key}`,
    metadata: { blocks: [{ type: "text", text }], routeDecision: "HOME_TIDY" },
  });
  return count;
}
