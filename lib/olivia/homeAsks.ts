import type { SupabaseClient } from "@supabase/supabase-js";
import { getOrCreateAssistantConversation, saveAssistantMessage } from "@/lib/assistant/conversations/service";
import { approveSourceSeparation } from "@/lib/core/commands/photo";
import { isPhotoProjectPendingVisible } from "@/lib/photo-storage/notificationPolicy";
import type { PhotoStorageProject } from "@/lib/photo-storage/types";
import { shiftDailyWorkDate } from "./dailyWorkMemo";
import { buildOliviaRuntimeContext } from "./runtime/buildRuntimeContext";
import { findOverdueSchedules, setScheduleCompleted, type ScheduleTask } from "./scheduleCheck";
import type { HomeAskBlock } from "./v2/types";
import type { TrackedPhotoJob } from "./v2/verifiedWork";

export type HomeAskAnswer = "done" | "approve" | "later";

type AskRow = {
  id: string;
  owner_id: string;
  conversation_id: string;
  external_message_id: string;
  metadata: Record<string, unknown> | null;
};
type StoredAsk = { row: AskRow; block: HomeAskBlock };
type ScheduleAsk = Extract<HomeAskBlock, { kind: "schedule_overdue" }>;
type JpgAsk = Extract<HomeAskBlock, { kind: "jpg_approval" }>;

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
  return block.kind === "schedule_overdue"
    ? `${scheduleWhen(block, today)} ${block.title} 끝나셨나요?`
    : `JPG정리 승인 대기 ${block.projects.length}건이 있어요. 진행할까요?`;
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

async function writeAsk(db: SupabaseClient, row: AskRow, block: HomeAskBlock, content?: string) {
  const { error } = await db.from("olivia_chat_messages")
    .update({ metadata: { ...(row.metadata ?? {}), blocks: [block] }, ...(content ? { content } : {}) })
    .eq("id", row.id).eq("owner_id", row.owner_id);
  if (error) throw new Error(`먼저 묻기 상태 저장 실패: ${error.message}`);
}

async function readPendingJpgProjects(db: SupabaseClient, now: number) {
  const { data, error } = await db.from("photo_storage_projects")
    .select("id,project_name,status,notification_deferred_until,notification_dismissed_at")
    .in("status", ["READY", "DEFERRED"]).order("updated_at", { ascending: false }).limit(30);
  if (error) throw new Error(`JPG정리 승인 대기 조회 실패: ${error.message}`);
  return ((data ?? []) as Pick<PhotoStorageProject, "id" | "project_name" | "status" | "notification_deferred_until" | "notification_dismissed_at">[])
    .filter((project) => isPhotoProjectPendingVisible(project, now))
    .map((project) => ({ id: project.id, name: project.project_name || "이름 없는 폴더" }));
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
    readPendingJpgProjects(db, at.getTime()),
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

  const jpgAsks = asks.filter((ask): ask is { row: AskRow; block: JpgAsk } => ask.block.kind === "jpg_approval");
  const answered = new Set(jpgAsks.filter(isAnswered).flatMap(({ block }) => block.projects.map(({ id }) => id)));
  const projects = pendingProjects.filter(({ id }) => !answered.has(id));
  const askId = `home-ask:jpg-approval:${today}`;
  const current = jpgAsks.find(({ block }) => block.askId === askId);
  for (const ask of jpgAsks) {
    if (ask.block.state === "pending" && (ask !== current || !projects.length)) await expire(ask);
  }
  if (projects.length && !current) {
    await post({ type: "home_ask", askId, state: "pending", kind: "jpg_approval", projects });
  } else if (projects.length && current?.block.state === "pending"
    && projects.map(({ id }) => id).sort().join() !== current.block.projects.map(({ id }) => id).sort().join()) {
    // 묻는 사이에 새 폴더가 들어오거나 다른 곳에서 승인됐으면 카드의 건수를 실제와 맞춘다.
    const block: HomeAskBlock = { ...current.block, projects, error: undefined };
    await writeAsk(db, current.row, block, askText(block, today));
    changed += 1;
  }
  return changed;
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

  const attempts = (block.attempts ?? 0) + 1;
  const report = (message: string, trackedPhotoJobs: TrackedPhotoJob[] = []) => saveAssistantMessage(db, {
    ownerId: input.ownerId, conversationId: row.conversation_id, role: "assistant", channel: "web",
    content: message, parentMessageId: row.id, externalMessageId: `home-ask-result:${input.askId}:${attempts}`,
    metadata: { blocks: [{ type: "text", text: message }], routeDecision: "HOME_ASK_RESULT",
      ...(trackedPhotoJobs.length ? { trackedPhotoJobs } : {}) },
  });

  if (input.answer === "later") {
    const message = block.kind === "schedule_overdue"
      ? `${block.title} — 아직 체크하지 않았어요.`
      : `JPG정리 승인 대기 ${block.projects.length}건은 그대로 두었어요. ‘대표님 확인’에서 진행할 수 있어요.`;
    await writeAsk(db, row, { ...block, state: "later", error: undefined, attempts });
    await report(message);
    return { ok: true, message };
  }

  if (block.kind === "schedule_overdue") {
    if (input.answer !== "done") return { ok: false, status: 400, error: "이 질문에 맞지 않는 답이에요." };
    if (!await setScheduleCompleted(db, block.taskId, true)) return { ok: false, status: 404, error: "일정이 이미 삭제됐어요." };
    const message = `✓ ${block.title} — 완료로 체크했어요`;
    await writeAsk(db, row, { ...block, state: "done", error: undefined, attempts });
    await report(message);
    return { ok: true, message };
  }

  if (input.answer !== "approve") return { ok: false, status: 400, error: "이 질문에 맞지 않는 답이에요." };
  const chosen = input.projectIds ? block.projects.filter(({ id }) => input.projectIds!.includes(id)) : block.projects;
  if (!chosen.length) return { ok: false, status: 400, error: "진행할 폴더를 골라 주세요." };
  const started: typeof chosen = [];
  const failed: Array<{ id: string; name: string; reason: string }> = [];
  for (const project of chosen) {
    const result = await approveSourceSeparation(db, project.id);
    if (result.ok) started.push(project);
    else failed.push({ ...project, reason: result.reason });
  }
  const left = block.projects.length - chosen.length;
  const message = [
    started.length ? `JPG정리 ${started.length}건을 시작했어요. ${started.map(({ id, name }) => `${name}(작업 ${id.slice(0, 8)})`).join(", ")}` : "",
    failed.length ? `시작하지 못한 ${failed.length}건: ${failed.map(({ name, reason }) => `${name} — ${reason}`).join(" / ")}` : "",
    left ? `고르지 않은 ${left}건은 ‘대표님 확인’에 남아 있어요.` : "",
  ].filter(Boolean).join("\n");
  await writeAsk(db, row, failed.length
    ? { ...block, projects: failed.map(({ id, name }) => ({ id, name })), error: `${failed.length}건을 시작하지 못했어요. ${failed[0].reason}`, attempts }
    : { ...block, state: "done", error: undefined, attempts });
  await report(message, started.map(({ id }) => ({ id, task: "jpg-prep", label: "JPG 정리" })));
  return { ok: true, message };
}
