import type { SupabaseClient } from "@supabase/supabase-js";
import { getOrCreateAssistantConversation, saveAssistantMessage } from "@/lib/assistant/conversations/service";
import { approveSourceSeparation } from "@/lib/core/commands/photo";
import { isPhotoProjectAwaitingAnswer, isStalePending, stalePendingCutoff } from "@/lib/photo-storage/notificationPolicy";
import { acknowledgePhotoStorageEvents } from "@/lib/photo-storage/server";
import type { PhotoStorageProject } from "@/lib/photo-storage/types";
import { shiftDailyWorkDate } from "./dailyWorkMemo";
import { summarizeNames } from "./desktop/homeSections";
import { dismissHomeItem } from "./homeDismissals";
import { buildOliviaRuntimeContext } from "./runtime/buildRuntimeContext";
import { findOverdueSchedules, setScheduleCompleted, type ScheduleTask } from "./scheduleCheck";
import type { HomeAskBlock } from "./v2/types";
import type { TrackedPhotoJob } from "./v2/verifiedWork";

export type HomeAskAnswer = "done" | "not_done" | "approve" | "archive" | "later";

type AskRow = {
  id: string;
  owner_id: string;
  conversation_id: string;
  external_message_id: string;
  metadata: Record<string, unknown> | null;
};
type StoredAsk = { row: AskRow; block: HomeAskBlock };
type ScheduleAsk = Extract<HomeAskBlock, { kind: "schedule_overdue" }>;
type ProjectAsk = Extract<HomeAskBlock, { projects: unknown }>;

const ASK_COLUMNS = "id,owner_id,conversation_id,external_message_id,metadata";

function askBlock(row: AskRow): HomeAskBlock | undefined {
  const blocks = Array.isArray(row.metadata?.blocks) ? row.metadata.blocks as HomeAskBlock[] : [];
  return blocks.find((block) => block?.type === "home_ask");
}

/** "어제 11시", "오늘 14시 30분", "어제"처럼 짧게 말한다. */
export function scheduleWhen(task: Pick<ScheduleTask, "date" | "time">, today: string) {
  const day = task.date === today ? "오늘" : task.date === shiftDailyWorkDate(today, -1) ? "어제"
    : `${Number(task.date.slice(5, 7))}월 ${Number(task.date.slice(8, 10))}일`;
  const [hour, minute] = (task.time ?? "").split(":").map(Number);
  if (!task.time || !Number.isFinite(hour)) return day;
  return `${day} ${hour}시${minute ? ` ${minute}분` : ""}`;
}

function askText(block: HomeAskBlock, today: string) {
  if (block.kind === "schedule_overdue") return `${scheduleWhen(block, today)} ${block.title} 끝나셨나요?`;
  return block.kind === "jpg_approval"
    ? `JPG정리 승인 대기 ${block.projects.length}건이 있어요. 한 번에 진행할까요?`
    : `오래된 승인 대기 ${block.projects.length}건 — 정리할까요?`;
}

async function readAsks(db: SupabaseClient, ownerId: string): Promise<StoredAsk[]> {
  const { data, error } = await db.from("olivia_chat_messages").select(ASK_COLUMNS)
    .eq("owner_id", ownerId).like("external_message_id", "home-ask:%")
    .order("created_at", { ascending: false }).limit(300);
  if (error) throw new Error(`먼저 묻기 기록 조회 실패: ${error.message}`);
  return ((data ?? []) as AskRow[]).flatMap((row) => {
    const block = askBlock(row);
    return block ? [{ row, block }] : [];
  });
}

async function writeAsk(db: SupabaseClient, row: AskRow, block: HomeAskBlock, content?: string, metadata: Record<string, unknown> = {}) {
  const { error } = await db.from("olivia_chat_messages")
    .update({ metadata: { ...(row.metadata ?? {}), ...metadata, blocks: [block] }, ...(content ? { content } : {}) })
    .eq("id", row.id).eq("owner_id", row.owner_id);
  if (error) throw new Error(`먼저 묻기 상태 저장 실패: ${error.message}`);
}

type PendingProject = Pick<PhotoStorageProject, "id" | "project_name" | "status" | "updated_at" | "notification_deferred_until" | "notification_dismissed_at">;

const STALE_STATUSES = ["READY", "DEFERRED", "MERGE_COMPLETED"];

/** 승인 대기 폴더를 최근순으로 읽어, 지금 물어볼 JPG정리와 30일 넘게 그대로인 것(분류 대기 포함)으로 나눈다. */
async function readPendingProjects(db: SupabaseClient, now: number) {
  const { data, error } = await db.from("photo_storage_projects")
    .select("id,project_name,status,updated_at,notification_deferred_until,notification_dismissed_at")
    .in("status", STALE_STATUSES).is("notification_dismissed_at", null)
    .order("updated_at", { ascending: false }).limit(1000);
  if (error) throw new Error(`JPG정리 승인 대기 조회 실패: ${error.message}`);
  const named = (projects: PendingProject[]) => projects.map(({ id, project_name }) => ({ id, name: project_name || "이름 없는 폴더" }));
  const rows = (data ?? []) as PendingProject[];
  return {
    current: named(rows.filter((project) => project.status !== "MERGE_COMPLETED" && !isStalePending(project.updated_at, now) && isPhotoProjectAwaitingAnswer(project, now))),
    stale: named(rows.filter((project) => isStalePending(project.updated_at, now))),
  };
}

const isAnswered = ({ block }: StoredAsk) => block.state === "done" || block.state === "later";

/**
 * 지금 물어볼 것이 있으면 채팅에 카드를 남긴다. 같은 질문은 하루 한 번이고, 답한 질문은 다시 묻지 않는다.
 * 새로 남기거나 바꾼 카드 수를 돌려준다.
 */
export async function checkHomeAsks(db: SupabaseClient, ownerId: string, at = new Date()): Promise<number> {
  const today = buildOliviaRuntimeContext(at).todayISO;
  const [asks, overdue, pendingProjects] = await Promise.all([
    readAsks(db, ownerId),
    findOverdueSchedules(db, today, at.getTime()),
    readPendingProjects(db, at.getTime()),
  ]);
  let conversationId: string | undefined;
  let changed = 0;
  const post = async (block: HomeAskBlock) => {
    conversationId ??= (await getOrCreateAssistantConversation(db, ownerId)).id;
    const saved = await saveAssistantMessage(db, {
      ownerId, conversationId, role: "assistant", channel: "web",
      content: askText(block, today), externalMessageId: block.askId,
      metadata: { blocks: [block], routeDecision: "HOME_ASK" },
    });
    if (!saved.duplicate) changed += 1;
  };
  const expire = async ({ row, block }: StoredAsk) => {
    await writeAsk(db, row, { ...block, state: "expired" });
    changed += 1;
  };

  const scheduleAsks = asks.filter((ask): ask is { row: AskRow; block: ScheduleAsk } => ask.block.kind === "schedule_overdue");
  const overdueIds = new Set(overdue.map(({ id }) => id));
  for (const ask of scheduleAsks) {
    if (ask.block.state === "pending" && !overdueIds.has(ask.block.taskId)) await expire(ask);
  }
  for (const task of overdue) {
    const previous = scheduleAsks.filter(({ block }) => block.taskId === task.id);
    const askId = `home-ask:schedule:${task.id}:${today}`;
    if (previous.some((ask) => isAnswered(ask) || ask.block.askId === askId)) continue;
    for (const ask of previous) if (ask.block.state === "pending") await expire(ask);
    await post({ type: "home_ask", askId, state: "pending", kind: "schedule_overdue", taskId: task.id, title: task.title, date: task.date, time: task.time });
  }

  const askAboutProjects = async (kind: ProjectAsk["kind"], askId: string, pending: ProjectAsk["projects"]) => {
    const previous = asks.filter((ask): ask is { row: AskRow; block: ProjectAsk } => ask.block.kind === kind);
    const answered = new Set(previous.filter(isAnswered).flatMap(({ block }) => block.projects.map(({ id }) => id)));
    const projects = pending.filter(({ id }) => !answered.has(id));
    const current = previous.find(({ block }) => block.askId === askId);
    for (const ask of previous) {
      if (ask.block.state === "pending" && (ask !== current || !projects.length)) await expire(ask);
    }
    if (projects.length && !current) {
      await post({ type: "home_ask", askId, state: "pending", kind, projects });
    } else if (projects.length && current?.block.state === "pending"
      && projects.map(({ id }) => id).sort().join() !== current.block.projects.map(({ id }) => id).sort().join()) {
      // 묻는 사이에 새 폴더가 들어오거나 다른 곳에서 승인됐으면 질문의 건수를 실제와 맞춘다.
      const block: HomeAskBlock = { ...current.block, projects, error: undefined };
      await writeAsk(db, current.row, block, askText(block, today));
      changed += 1;
    }
  };
  await askAboutProjects("stale_approvals", `home-ask:stale-approvals:${today}`, pendingProjects.stale);
  await askAboutProjects("jpg_approval", `home-ask:jpg-approval:${today}`, pendingProjects.current);
  return changed;
}

/** 삭제하지 않고 알림에서만 치운다. 묻는 사이에 승인됐거나 상태가 바뀐 폴더는 건드리지 않는다. */
async function archiveStaleProjects(db: SupabaseClient, ids: string[]): Promise<number> {
  const now = Date.now();
  let archived = 0;
  for (let start = 0; start < ids.length; start += 100) {
    const { data, error } = await db.from("photo_storage_projects")
      .update({ notification_dismissed_at: new Date(now).toISOString() })
      .in("id", ids.slice(start, start + 100)).in("status", STALE_STATUSES)
      .is("notification_dismissed_at", null).lt("updated_at", stalePendingCutoff(now)).select("id");
    if (error) throw new Error(`오래된 승인 대기 보관 실패: ${error.message}`);
    const done = (data ?? []).map(({ id }) => String(id));
    archived += done.length;
    if (done.length) await acknowledgePhotoStorageEvents(db, done).catch((ackError) => { console.error("[home-asks] 보관한 폴더의 알림 정리 실패", ackError); });
  }
  return archived;
}

export type HomeAskResult = { ok: true; message: string; alreadyAnswered?: boolean } | { ok: false; status: number; error: string };

export async function answerHomeAsk(db: SupabaseClient, input: {
  ownerId: string;
  askId: string;
  answer: HomeAskAnswer;
  projectIds?: string[];
}): Promise<HomeAskResult> {
  const { data, error } = await db.from("olivia_chat_messages").select(ASK_COLUMNS)
    .eq("owner_id", input.ownerId).eq("channel", "web").eq("external_message_id", input.askId).maybeSingle();
  if (error) throw new Error(`먼저 묻기 카드 조회 실패: ${error.message}`);
  const row = data as AskRow | null;
  const block = row ? askBlock(row) : undefined;
  if (!row || !block) return { ok: false, status: 404, error: "질문 카드를 찾지 못했어요." };
  if (block.state !== "pending") return { ok: true, alreadyAnswered: true, message: "이미 처리한 질문이에요." };

  // 답은 질문이 있던 자리에 한 줄 결과로 남긴다. 시작한 작업은 이 메시지에 묶어 끝났을 때 같은 대화에 알린다.
  const close = async (state: "done" | "later", result: string, metadata?: Record<string, unknown>): Promise<HomeAskResult> => {
    await writeAsk(db, row, { ...block, state, result, error: undefined }, result, metadata);
    return { ok: true, message: result };
  };
  const mismatch: HomeAskResult = { ok: false, status: 400, error: "이 질문에 맞지 않는 답이에요." };

  if (block.kind === "schedule_overdue") {
    if (input.answer === "later") return close("later", `${block.title} — 아직 체크하지 않았어요`);
    if (input.answer === "not_done") {
      await dismissHomeItem(db, "schedule.not_done", { id: block.taskId, date: block.date });
      return close("done", `${block.title} — 안 한 일정으로 정리했어요`);
    }
    if (input.answer !== "done") return mismatch;
    if (!await setScheduleCompleted(db, block.taskId, true)) return { ok: false, status: 404, error: "일정이 이미 삭제됐어요." };
    return close("done", `✓ ${block.title} — 완료로 체크했어요`);
  }

  if (block.kind === "stale_approvals") {
    if (input.answer !== "archive") return mismatch;
    const archived = await archiveStaleProjects(db, block.projects.map(({ id }) => id));
    const left = block.projects.length - archived;
    return close("done", [
      archived ? `✓ 오래된 승인 대기 ${archived}건을 보관 처리했어요. 파일은 그대로예요.` : "보관 처리한 폴더가 없어요.",
      left ? `${left}건은 그사이 상태가 바뀌어 그대로 두었어요.` : "",
    ].filter(Boolean).join(" "));
  }

  if (input.answer === "later") {
    return close("later", `JPG정리 승인 대기 ${block.projects.length}건은 그대로 두었어요. ‘대표님 확인’에서 진행할 수 있어요.`);
  }
  if (input.answer !== "approve") return mismatch;
  const chosen = input.projectIds ? block.projects.filter(({ id }) => input.projectIds!.includes(id)) : block.projects;
  if (!chosen.length) return { ok: false, status: 400, error: "진행할 폴더를 골라 주세요." };
  const started: typeof chosen = [];
  const failed: Array<{ id: string; name: string; reason: string }> = [];
  for (const project of chosen) {
    const approval = await approveSourceSeparation(db, project.id);
    if (approval.ok) started.push(project);
    else failed.push({ ...project, reason: approval.reason });
  }
  const left = block.projects.length - chosen.length;
  const message = [
    started.length ? `✓ JPG정리 ${started.length}건을 시작했어요. ${summarizeNames(started.map(({ id, name }) => `${name}(작업 ${id.slice(0, 8)})`))}` : "",
    failed.length ? `시작하지 못한 ${failed.length}건: ${summarizeNames(failed.map(({ name, reason }) => `${name} — ${reason}`))}` : "",
    left ? `고르지 않은 ${left}건은 ‘대표님 확인’에 남아 있어요.` : "",
  ].filter(Boolean).join("\n");
  const tracked: TrackedPhotoJob[] = [
    ...(Array.isArray(row.metadata?.trackedPhotoJobs) ? row.metadata.trackedPhotoJobs as TrackedPhotoJob[] : []),
    ...started.map(({ id }) => ({ id, task: "jpg-prep" as const, label: "JPG 정리" })),
  ];
  const metadata = tracked.length ? { trackedPhotoJobs: tracked } : {};
  if (!failed.length) return close("done", message, metadata);
  // 실패한 폴더만 질문에 남겨 다시 누를 수 있게 한다.
  await writeAsk(db, row, { ...block, projects: failed.map(({ id, name }) => ({ id, name })), error: message }, message, metadata);
  return { ok: true, message };
}
