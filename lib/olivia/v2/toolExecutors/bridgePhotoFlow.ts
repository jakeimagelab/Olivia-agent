import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isBridgeSceneTask, type BridgePhotoRequest, type BridgePhotoTask } from "@/lib/photo-bridge/chatPhotoTask";
import type { OliviaContextSnapshot } from "@/lib/olivia/v2/types";
import type { BridgeChatChoice, BridgeChatJob, BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import { BRIDGE_REPLY_DECLINE, BRIDGE_REPLY_EXPRESSION, BRIDGE_REPLY_NUMBER, BRIDGE_REPLY_POSITIVE } from "@/lib/photo-bridge/chatPhotoReply";
import { bridgeChatColorNames } from "@/lib/photo-bridge/chatPhotoScope";
import { bridgePhotoFolderCandidates, resolveChosenBridgeFolder, type BridgePhotoFolder } from "./bridgePhotoFolders";
import { isFilteredBridgeTask, photoScopeHeading, prepareBridgePhotoScope, type BridgePhotoScope } from "./bridgePhotoScope";
import { BRIDGE_TASK_HELP, openBridgeTaskTool, bridgeGalleryCustomers, bridgeGalleryLinkedCustomer, bridgePhotoClassificationState, bridgePhotoTaskTitles, startBridgePhotoTask, type BridgePhotoRun } from "./bridgePhotoTask";
import { callOliviaApi } from "./http";

const flowLifetime = 15 * 60_000;
const finishLifetime = 4 * 60 * 60_000;
type Decision = { whole: boolean; prepare: boolean; signature?: string };
const initialDecision: Decision = { whole: false, prepare: false };

export type BridgePhotoFlow = {
  id: string;
  expiresAt: number;
  tasks: BridgePhotoTask[];
  folder?: BridgePhotoFolder;
  clientId?: string;
  decision: Decision;
  confirmIntent?: boolean;
  prompt?: { kind: "multiple" | "folder" | "scope" | "client" | "cancel" | "intent"; folders?: BridgePhotoFolder[]; clients?: string[] };
  waiting?: BridgeChatJob;
};

export type PreparedBridgeTurn = {
  message: string;
  flow?: BridgePhotoFlow;
  choices?: BridgeChatChoice[];
  start?: () => Promise<BridgePhotoRun>;
  retainPrevious?: boolean;
  repeatKey?: string;
};

const newFlow = (tasks: BridgePhotoTask[]): BridgePhotoFlow => ({
  id: randomUUID(), expiresAt: Date.now() + flowLifetime, tasks, decision: initialDecision,
});

export function readBridgePhotoFlow(value: unknown): BridgePhotoFlow | undefined {
  if (!value || typeof value !== "object") return;
  const flow = value as BridgePhotoFlow;
  if (typeof flow.id !== "string" || !Array.isArray(flow.tasks) || !flow.decision || flow.expiresAt <= Date.now()) return;
  return flow;
}

export function isBridgePhotoButtonReply(message: string) {
  return BRIDGE_REPLY_EXPRESSION.test(message);
}

export function isBridgePhotoReply(message: string) {
  return BRIDGE_REPLY_EXPRESSION.test(message) || BRIDGE_REPLY_POSITIVE.test(message) || BRIDGE_REPLY_DECLINE.test(message) || BRIDGE_REPLY_NUMBER.test(message);
}

export function bridgePhotoReplyChoice(message: string, flow: BridgePhotoFlow): number | "resume" | undefined {
  const reply = BRIDGE_REPLY_EXPRESSION.exec(message);
  if (reply) {
    if (reply[2] !== flow.id) return;
    if (reply[1] === "이어서") return "resume";
    return Number(reply[3]);
  }
  if (BRIDGE_REPLY_DECLINE.test(message)) return 0;
  if (flow.prompt?.kind !== "folder" && flow.prompt?.kind !== "client" && BRIDGE_REPLY_POSITIVE.test(message)) return 1;
  if (BRIDGE_REPLY_NUMBER.test(message)) return Number(message.match(/^\d+/u)?.[0]);
}

function ask(flow: BridgePhotoFlow, message: string, labels: readonly string[], prompt: BridgePhotoFlow["prompt"]): PreparedBridgeTurn {
  const id = randomUUID();
  const entries = labels.map((label, index) => ({ label, value: `사진 작업 선택 ${id} ${index + 1}` }));
  return {
    message, flow: { ...flow, id, prompt, expiresAt: Date.now() + flowLifetime },
    choices: [...entries, { label: "취소", value: `사진 작업 선택 ${id} 0` }],
  };
}

function scopeSignature(scope: BridgePhotoScope) {
  return createHash("sha256").update(JSON.stringify([
    scope.folder.key, scope.folder.row?.updated_at, scope.folder.nasPath, scope.count, scope.whole, scope.paths,
  ])).digest("hex");
}

function scopeConfirmation(request: BridgePhotoTask, scope: BridgePhotoScope, prepare: boolean) {
  const actions = [
    prepare ? "JPG 정리부터 하고 이어서 분류" : undefined,
    request.task === "rename" ? [
      "파일 이름변경",
      request.options.pattern ?? (request.options.prefix ? undefined : "사진_{n}"),
      request.options.prefix ? `접두어 ${request.options.prefix}` : undefined,
      request.options.startNumber !== undefined ? `${request.options.startNumber}번부터` : undefined,
    ].filter(Boolean).join(" · ") : undefined,
  ].filter(Boolean).join(" · ");
  return actions || "폴더 전체로 진행";
}

export function bridgeWholeFolderConfirmation(scope: Pick<BridgePhotoScope, "whole" | "count" | "implicitWhole">, task: BridgePhotoTask["task"]) {
  return task !== "customer-import" && task !== "classification-review"
    && scope.whole && (scope.implicitWhole || scope.count === undefined || scope.count >= 500);
}

export type RecentBridgePhotoRun = { job: BridgeChatJob; key: string; expiresAt: number };

export function readRecentBridgePhotoRuns(value: unknown): RecentBridgePhotoRun[] {
  if (!Array.isArray(value)) return [];
  return (value as RecentBridgePhotoRun[]).filter((run) => run && typeof run.key === "string"
    && run.expiresAt > Date.now() && Boolean(run.job?.id)).slice(0, 12);
}

function confirmationSummary(request: BridgePhotoTask, folder?: string) {
  const { filter, options } = request;
  const condition = [
    filter.rating ? `★${filter.rating.value}${filter.rating.atLeast ? " 이상" : ""}` : "",
    filter.color ? `${bridgeChatColorNames[filter.color]} 라벨` : "",
    filter.mode === "selection" ? "선택 사진" : "",
  ].filter(Boolean).join(" · ");
  const settings = request.task === "resize" ? `${options.longEdge ?? 4000}px · Q${options.quality ?? 95}`
    : options.pattern ?? (options.classification !== "all" ? options.classification : undefined);
  return `“${folder ?? "현재 작업"}” 폴더의 ${[condition, settings, bridgePhotoTaskTitles[request.task]].filter(Boolean).join(" ")}`;
}

function repeatKey(request: BridgePhotoTask, scope: BridgePhotoScope) {
  const { folder, paths } = scope;
  return createHash("sha256").update(JSON.stringify([
    request.task, folder.key, scope.filterLabel, request.options,
    paths?.toSorted(), scope.count, scope.needsLocalMarks,
  ])).digest("hex");
}

async function prepareFlow(
  db: SupabaseClient, context: OliviaContextSnapshot, flow: BridgePhotoFlow, recentRuns: RecentBridgePhotoRun[] = [],
): Promise<PreparedBridgeTurn> {
  const incoming = flow.tasks[0];
  if (!incoming) return { message: "요청한 사진 작업을 마쳤습니다." };
  const request: BridgePhotoTask = isBridgeSceneTask(incoming.task)
    ? { ...incoming, filter: { mode: "all" } }
    : incoming;
  if (request.task === "rename" && request.options.pattern && (
    request.options.pattern.split("{n}").length !== 2 || /[\\/:?*"<>|]/u.test(request.options.pattern)
  )) return { message: "이름 패턴에는 번호 자리 {n}을 한 번만 넣어 주세요. 예를 들어 서울온안과_{n}을 사용할 수 있습니다." };
  const label = bridgePhotoTaskTitles[request.task];
  const current = context.photoTool;
  if (request.jpgPrepCommand === "run" && current?.tool !== "jpg-prep") {
    return { message: "JPG 정리 창을 열고 그 폴더의 미리보기를 먼저 확인해 주세요." };
  }
  const available = flow.folder ? [flow.folder] : await bridgePhotoFolderCandidates(db, context, request);
  if (!available.length && request.folder) {
    const fallback = await prepareFlow(db, context, { ...flow, tasks: [{ ...request, folder: undefined }, ...flow.tasks.slice(1)] }, recentRuns);
    return { ...fallback, message: `“${request.folder}” 폴더를 찾지 못해 현재 작업 폴더를 확인했습니다. ${fallback.message}` };
  }
  if (flow.confirmIntent && available.length === 1) {
    const folder = available[0];
    return ask({ ...flow, folder, confirmIntent: false }, `${confirmationSummary(request, folder.label)}을 진행할까요?`,
      ["이 조건으로 진행"], { kind: "intent" });
  }
  if (!available.length && flow.confirmIntent) return { message: `${confirmationSummary(request)}을 진행할 폴더를 알려 주실래요?` };
  const runOpenTool = request.runOpenTool && request.task !== "classification";
  if (current && available.length === 1 && current.folderKey === available[0].key && current.tool === request.task
    && (request.task === "jpg-prep" || runOpenTool)) {
    const command = runOpenTool ? "run" : request.jpgPrepCommand ?? "preview";
    const message = request.task === "raw-match" ? `“${current.label}” 폴더에서 RAW 매칭을 실행할 수 있는지 확인합니다.`
      : command === "preview" ? `“${current.label}” 폴더의 JPG 정리 미리보기를 요청했어요.` : `“${current.label}” 폴더의 ${label} 실행을 요청했습니다.`;
    if (command === "run") {
      const key = request.task === "jpg-prep"
        ? createHash("sha256").update(JSON.stringify([current.folderKey, current.sessionId, "jpg-prep:run"])).digest("hex") : undefined;
      if (key && recentRuns.some((run) => run.key === key && context.finishedBridgePhotoJobs?.includes(run.job.id))) {
        return { message: `“${current.label}” 폴더의 JPG 정리는 이미 완료했습니다.`, retainPrevious: true };
      }
      const id = randomUUID();
      const task: BridgeChatTaskHandoff = { id, task: request.task, folderKey: current.folderKey, filter: request.filter, options: request.options };
      return { message, flow, repeatKey: key, start: async () => ({
        action: { type: "OPEN_PHOTO_TOOL_COMMAND", target: current, command, task },
        job: { id, kind: "local", task: request.task, label },
      }) };
    }
    return { message, start: async () => ({ action: { type: "OPEN_PHOTO_TOOL_COMMAND", target: current, command } }) };
  }
  if (request.jpgPrepCommand === "run") return { message: "JPG 정리 창을 열고 그 폴더의 미리보기를 먼저 확인해 주세요." };
  const candidates = available;
  if (!candidates.length) return { message: `${request.folder ? `“${request.folder}” 폴더를` : "작업 폴더를"} 못 찾았어요. Bridge에서 폴더를 열어 주세요.` };
  if (candidates.length > 1) return ask({ ...flow, confirmIntent: false },
    flow.confirmIntent ? `${confirmationSummary(request)}에 사용할 폴더를 골라 주실래요?` : "촬영 폴더가 여러 곳입니다. 작업할 폴더를 골라 주세요.",
    candidates.map((candidate) => candidate.nasPath ?? candidate.label), { kind: "folder", folders: candidates });

  const folder = await resolveChosenBridgeFolder(db, candidates[0], context, request);
  const scope = await prepareBridgePhotoScope(folder, request);
  const heading = photoScopeHeading(scope, label);
  const key = repeatKey(request, scope);
  const recent = recentRuns.find((run) => run.key === key);
  if (recent) {
    const status = recent.job.kind === "local"
      ? context.finishedBridgePhotoJobs?.includes(recent.job.id) ? "COMPLETED" : undefined
      : await readBridgePhotoJobStatus(db, recent.job);
    if (recent.job.kind === "local" && status === "COMPLETED" || bridgeJobFinished(recent.job, status)) {
      return { message: `“${folder.label}” 폴더의 같은 조건 ${label} 작업은 이미 완료했습니다.`, retainPrevious: true };
    }
  }
  if (scope.count === 0 && request.task !== "raw-match") return { message: `“${folder.label}”에 ${scope.filterLabel === "폴더 전체" ? "JPG가" : "조건에 맞는 JPG가"} 없습니다.` };

  let decision = flow.decision;
  const signature = scopeSignature(scope);
  if (decision.signature && decision.signature !== signature) decision = initialDecision;
  flow = { ...flow, folder: candidates[0], decision };
  const needsWhole = bridgeWholeFolderConfirmation(scope, request.task) && !decision.whole;
  const needsPrep = request.task === "classification" && !decision.prepare
    && !(await bridgePhotoClassificationState(db, folder)).prepared;
  if (needsWhole || needsPrep) {
    const confirmation = scopeConfirmation(request, scope, needsPrep);
    const message = needsPrep ? `${heading}. JPG 정리부터 할까요?`
      : scope.implicitWhole ? `${heading}. ${request.task === "jpg-prep" ? "JPG 정리는 촬영 폴더 전체를 대상으로 합니다." : "고른 사진이 없습니다."} 폴더 전체로 진행할까요?`
      : `${heading}. ${confirmation}을 진행할까요?`;
    return ask({ ...flow, decision: { whole: decision.whole || needsWhole,
      prepare: decision.prepare || needsPrep, signature } }, message, [confirmation], { kind: "scope" });
  }

  if (request.task === "gallery-send") {
    const clientId = flow.clientId ?? await bridgeGalleryLinkedCustomer(db, scope.folder);
    if (!clientId) {
      const clients = await bridgeGalleryCustomers(db, folder);
      if (!clients.length) return { message: "갤러리를 연결할 고객을 찾지 못했습니다. 촬영 건에서 고객을 연결해 주세요." };
      return ask(flow, "갤러리를 연결할 고객을 골라 주세요.", clients.map((client) => client.hospital_name), {
        kind: "client", clients: clients.map((client) => client.id),
      });
    }
    scope.folder.clientId = clientId;
  }

  const settings = request.task === "resize" ? ` (${request.options.longEdge ?? 4000}px · Q${request.options.quality ?? 95})`
    : request.task === "classification" && request.options.classification && request.options.classification !== "all" ? ` (${request.options.classification}만)` : "";
  const noRawPicks = request.task === "raw-match" && scope.count === 0;
  return {
    message: noRawPicks ? `“${folder.label.normalize("NFC")}”에 ${isFilteredBridgeTask(request) ? "조건에 맞는" : "고른"} 사진이 없습니다. Bridge에서 별점이나 컬러로 고른 뒤 다시 요청하거나, RAW 매칭 창에 파일명을 넣어 주세요.`
      : `${heading}${settings}${request.task === "raw-match" ? " 창에서 RAW 찾을 폴더를 선택해 주세요."
      : request.task === "rename" ? " 미리보기 요청" : " 작업 요청"}`,
    flow,
    repeatKey: key,
    start: () => current && current.tool !== request.task && request.task !== "classification-review"
      ? Promise.resolve(openBridgeTaskTool(request, scope, decision.whole, decision.prepare))
      : startBridgePhotoTask(db, request, scope, decision),
  };
}

export function nextBridgePhotoFlow(flow: BridgePhotoFlow | undefined, job: BridgeChatJob | undefined) {
  if (!flow || !job) return;
  const id = randomUUID();
  if (flow.tasks.length > 1) job.next = `사진 작업 이어서 ${id}`;
  return {
    ...flow, id, tasks: flow.tasks.slice(1), decision: initialDecision,
    prompt: undefined, waiting: job, expiresAt: Date.now() + finishLifetime,
  };
}

export async function readBridgePhotoJobStatus(db: SupabaseClient, job: BridgeChatJob) {
  if (job.kind === "local") return;
  const statusQuery = job.kind === "remote" ? db.from("remote_jobs").select("status,result") : db.from("photo_storage_projects").select("status");
  const { data, error } = await statusQuery.eq("id", job.id).maybeSingle();
  if (error) throw error;
  const result = data && "result" in data ? data.result : undefined;
  if (typeof result === "object" && result && "failed" in result && Number(result.failed) > 0) return "FAILED";
  return data?.status as string | undefined;
}

export function bridgeJobFinished(job: BridgeChatJob, status: string | undefined): boolean {
  if (job.kind === "remote") return status === "COMPLETED";
  if (job.task === "jpg-prep") return Boolean(status && /^(?:MERGE_COMPLETED|CLASSIFY_|COPY_)/u.test(status));
  return status === "CLASSIFY_COMPLETED";
}

export async function prepareBridgePhotoTurn(input: {
  db: SupabaseClient;
  context: OliviaContextSnapshot;
  request?: BridgePhotoRequest;
  previous?: BridgePhotoFlow;
  reply: string;
  claim?: (flow: BridgePhotoFlow) => Promise<boolean>;
  recentRuns?: RecentBridgePhotoRun[];
}): Promise<PreparedBridgeTurn | undefined> {
  const { db, context, request, previous, reply, recentRuns } = input;
  if (request?.kind === "question") return { message: request.tasks.map(({ task }) => BRIDGE_TASK_HELP[task]).join("\n") };
  if (request?.kind === "invalid") return { message: request.message ?? "사진 작업 조건을 확인해 주세요." };
  if (BRIDGE_REPLY_EXPRESSION.test(reply) && !previous) return { message: "사진 작업 선택이 만료되었습니다. 작업을 다시 요청해 주세요." };

  const selected = previous ? bridgePhotoReplyChoice(reply, previous) : undefined;
  if (previous && !previous.prompt && typeof selected === "number" && isBridgePhotoButtonReply(reply)) {
    return { message: "이미 답한 카드예요. 다시 하려면 채팅으로 요청해 주세요.", retainPrevious: true };
  }
  if (previous && selected !== undefined) {
    if (selected === 0) {
      if (previous.prompt?.kind === "cancel" && previous.waiting) return { message: "현재 작업을 계속합니다.", flow: { ...previous, prompt: undefined } };
      if (input.claim && !await input.claim(previous)) return { message: "이미 처리한 사진 작업입니다.", retainPrevious: true };
      return { message: "대기 중인 사진 작업을 취소했습니다." };
    }
    if (selected === "resume" && previous.waiting) {
      const status = await readBridgePhotoJobStatus(db, previous.waiting);
      if (previous.waiting.kind !== "local" && !bridgeJobFinished(previous.waiting, status)) return { message: "앞 작업이 완료되면 다음 사진 작업을 이어갑니다.", flow: previous };
      if (input.claim && !await input.claim(previous)) return { message: "이미 이어서 시작한 사진 작업입니다.", retainPrevious: true };
      return prepareFlow(db, context, { ...previous, waiting: undefined, prompt: undefined }, recentRuns);
    }
    const prompt = previous.prompt;
    if (!prompt || typeof selected !== "number") return;
    const folder = prompt.folders?.[selected - 1];
    const clientId = prompt.clients?.[selected - 1];
    if (prompt.kind === "folder" && !folder || prompt.kind === "client" && !clientId || selected !== 1 && !folder && !clientId) return;
    if (input.claim && !await input.claim(previous)) return { message: "이미 처리한 사진 작업 선택입니다.", retainPrevious: true };
    if (prompt.kind === "cancel" && previous.waiting) {
      const job = previous.waiting;
      if (job.kind === "local") return {
        message: `${job.label} 중지를 요청합니다.`,
        start: async () => ({ action: { type: "CANCEL_BRIDGE_PHOTO_JOB", jobId: job.id } }),
      };
      if (job.kind !== "remote") return { message: "이 작업의 중지는 머리줄의 작업 목록에서 확인해 주세요." };
      return {
        message: `${job.label} 중지를 요청합니다.`,
        start: async () => {
          await callOliviaApi(`/api/remote-jobs?id=${encodeURIComponent(job.id)}`, { method: "DELETE" });
          return { message: "안전하게 중지할 수 있는 지점에서 작업이 멈춥니다." };
        },
      };
    }
    return prepareFlow(db, context, { ...previous, prompt: undefined, folder: folder ?? previous.folder,
      clientId: clientId ?? previous.clientId }, recentRuns);
  }
  if (BRIDGE_REPLY_EXPRESSION.test(reply)) return { message: "사진 작업 선택이 바뀌었습니다. 가장 최근의 버튼을 사용해 주세요.", flow: previous };
  if (request?.kind === "cancel") {
    if (previous?.prompt && previous.tasks.some((candidate) => request.tasks.some(({ task }) => task === candidate.task))) {
      if (input.claim && !await input.claim(previous)) return { message: "이미 처리한 사진 작업입니다.", retainPrevious: true };
      return { message: "대기 중인 사진 작업을 취소했습니다." };
    }
    if (previous?.waiting && request.tasks.some(({ task }) => task === previous.waiting?.task)) {
      const status = await readBridgePhotoJobStatus(db, previous.waiting);
      if (status && /^(?:RUNNING|QUEUED|MERGING|COPYING|CLASSIFYING|MERGE_APPROVED|CLASSIFY_APPROVED|COPY_QUEUED|CLASSIFY_QUEUED)$/u.test(status)
        || context.runningBridgePhotoJobs?.includes(previous.waiting.id)) {
        return ask(previous, `${previous.waiting.label}이 진행 중입니다. 중지할까요?`, ["중지 요청"], { kind: "cancel" });
      }
    }
    return { message: "사진 작업을 시작하지 않았습니다.", retainPrevious: true };
  }
  if (request?.kind !== "execute" && request?.kind !== "confirm") return;
  const flow = { ...newFlow(request.tasks), confirmIntent: request.kind === "confirm" };
  if (request.tasks.length > 1) return ask(flow, `${request.tasks.map(({ task }) => bridgePhotoTaskTitles[task]).join(" → ")} 순서로 진행할까요?`,
    ["이 순서로 진행"], { kind: "multiple" });
  return prepareFlow(db, context, flow, recentRuns);
}
