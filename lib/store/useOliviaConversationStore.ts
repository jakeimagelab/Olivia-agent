"use client";

import { flushBridgeSelectionWrites } from "@/components/olivia-bridge/useOliviaBridgeSharedSelection";
import { create } from "zustand";
import { readFinishedBridgeChatJob, reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import { findOpenPhotoTool, sendOpenPhotoToolCommand } from "@/lib/photo-bridge/openPhotoTool";
import { useOliviaDesktopStore } from "./useOliviaDesktopStore";
import { executeOliviaAction } from "@/lib/olivia/agent/actionRouter";
import { buildOliviaPageContext, clearOliviaChatContextLink, getOliviaContextSnapshot, useOliviaContextStore } from "@/lib/store/oliviaContextStore";
import { useBackgroundJobsStore } from "@/lib/store/useBackgroundJobsStore";
import { useQuoteStore } from "@/lib/store/useQuoteStore";
import { useContractPdfHandlerStore } from "@/lib/store/useContractPdfHandlerStore";
import { usePhotoClassificationActionsStore } from "@/lib/store/usePhotoClassificationActionsStore";
// index.ts를 통해 import한다(registry.ts를 직접 import하면 안 됨) — index.ts가 builtins.ts를
// re-export하면서 select_match 등록 side effect를 트리거하기 때문이다.
import { getInlineTool, hasInProgressInlineTool } from "@/lib/olivia/inline-tools";
import { useOliviaLayoutStore } from "@/lib/store/useOliviaLayoutStore";
import type { OliviaMessageBlock, OliviaProgressStep, OliviaRunStreamPayload, OliviaStreamEvent, OliviaV2Message } from "@/lib/olivia/v2/types";
import { mergeConversationMessages } from "@/lib/olivia/conversationTimeline";
import { useOliviaChatDockStore } from "@/lib/store/useOliviaChatDockStore";
import { sanitizeOliviaAttachments, type OliviaChatAttachment } from "@/lib/olivia/chatAttachments";
import { resourceReferenceFromToolResult } from "@/lib/olivia/mobile/resources";
import {
  appendProgressStep,
  attachProgressToolCall,
  finalizeProgressSteps,
  resolveProgressToolCall,
} from "@/lib/olivia/v2/progressTimeline";
import { normalizePersistedAgentEngine } from "@/lib/olivia/v2/fallbackMetadata";
import { notifyCoreSnapshotUpdated } from "@/lib/core/client/projectSnapshotEvents";
import { verifiedWorkSummaryFromMetadata } from "@/lib/olivia/v2/verifiedWork";

export type { OliviaMessage } from "@/lib/olivia/v2/types";

export type OliviaConversationState = {
  conversationId?: string;
  messages: OliviaV2Message[];
  isHydrated: boolean;
  isSending: boolean;
  isStreaming: boolean;
  activeResponseId?: string;
  agentStatus?: string;
  pendingWorkspaceOpen: boolean;
  lastFailedContent?: string;
  // Task Session(코드 요청서 2026-08-17) — start_task_session/continue_task_session 도구가
  // 성공하면 여기 채워진다. components/olivia/OliviaTaskStrip.tsx가 이 값이 있을 때만 자기
  // 자신을 렌더링한다(61절 "어느 페이지에서도 Task Session 유지" — Persistent Chat과 같은
  // 컴포넌트 트리라 route 이동에도 그대로 남는다).
  activeTaskSessionId?: string;
  agentRuns: Record<string, OliviaRunStreamPayload>;
  // Olivia 2.0 Phase 1 — 입력창 draft를 OliviaConversation의 로컬 state가 아니라 여기서 소유한다.
  // 홈 ↔ 다른 워크스페이스 라우트 전환은 <OliviaConversation> portal의 대상 DOM 노드가
  // 바뀌는 순간이라, 컴포넌트 fiber가 안전하게 보존되는지에 기대지 않고 draft를 이 공유
  // store(모든 표면이 이미 구독 중)에 둬야 어떤 경우에도 타이핑 중이던 내용이 사라지지 않는다.
  draft: string;
  setDraft: (value: string) => void;
  appendMessage: (message: OliviaV2Message) => void;
  updateMessage: (id: string, updates: Partial<OliviaV2Message>) => void;
  setMessages: (messages: OliviaV2Message[]) => void;
  setSending: (value: boolean) => void;
  setStreaming: (value: boolean) => void;
  setAgentStatus: (status?: string) => void;
  setActiveTaskSessionId: (id?: string) => void;
  clearConversation: () => void;
  hydrate: () => Promise<void>;
  refreshConversation: () => Promise<void>;
  startNewConversation: () => Promise<void>;
  sendMessage: (content: string, attachments?: OliviaChatAttachment[]) => Promise<void>;
  stopResponse: () => void;
  retryLast: () => Promise<void>;
  approveAction: (approvalId: string, toolName: string, toolInput: Record<string, unknown>) => Promise<void>;
  cancelApproval: (approvalId: string) => Promise<void>;
  setClientTaskBlockState: (flowId: string, state: "pending" | "in_progress" | "done" | "cancelled" | "error") => void;
  confirmShootConfirmation: (insightId: string) => Promise<void>;
  snoozeShootConfirmation: (insightId: string) => Promise<void>;
};

let activeController: AbortController | null = null;
// messageId별로 버퍼를 분리한다 — 예전에는 모듈 전역 단일 변수(bufferedDelta/bufferedMessageId)
// 하나를 모든 요청이 같이 썼는데, 이러면 두 요청이 겹칠 때 한쪽 delta가 다른 메시지로 새어
// 들어갈 여지가 이론상 있었다(현재는 isSending 가드가 사실상 막아주지만, 관례가 아니라
// 구조적으로 안전하게 만든다).
const pendingDeltas = new Map<string, { delta: string; timer: ReturnType<typeof setTimeout> | null }>();
let hydrationPromise: Promise<void> | null = null;
let refreshPromise: Promise<void> | null = null;
let cacheTimer: ReturnType<typeof setTimeout> | null = null;

const CONVERSATION_CACHE_KEY = "olivia:conversation:v2";
// 서버의 Hermes 전체 상한(52초)이 오류/정리 이벤트를 보낼 시간을 확보하되 Vercel 60초
// 함수 제한보다 먼저 브라우저도 종료한다.
export const OLIVIA_CHAT_REQUEST_TIMEOUT_MS = 57_000;

function visibleChatFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  return /(?:폴더 조회|잡 생성|워커 응답 대기|응답 생성).*(?:시간이 초과|응답이 지연)/.test(message)
    ? message
    : "응답을 이어가지 못했어요. 다시 시도할까요?";
}

// 이 도구들이 실행되면(성공 시) OPEN_WORKSPACE/SWITCH_WORKSPACE ui_action이 뒤따른다 —
// lib/olivia/agent/uiActionResolvers.ts의 실제 매핑과 반드시 함께 유지. 결과가 오기 전
// tool_start 시점에 미리 알아서 워크스페이스 자리에 스켈레톤을 보여주기 위한 용도(Phase 4).
const WORKSPACE_OPENING_TOOLS = new Set(["create_quote", "create_contract", "create_conti", "show_workspace"]);

// Calendar creation is also reported from verified writes without a streamed tool result.
const CALENDAR_MUTATION_TOOLS = new Set([
  "calendar_update",
  "calendar_complete",
  "calendar_delete",
]);

type ConversationCache = {
  version: 2;
  conversationId?: string;
  messages: OliviaV2Message[];
  savedAt: string;
};

function readConversationCache(): ConversationCache | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const parsed = JSON.parse(localStorage.getItem(CONVERSATION_CACHE_KEY) || "null") as ConversationCache | null;
    if (parsed?.version !== 2 || !Array.isArray(parsed.messages)) return undefined;
    // 고른 폴더와 진행 상태는 새로고침하면 사라진다. 빈 카드가 "이미 열려 있음"으로 남지 않게 뺀다.
    return { ...parsed, messages: parsed.messages.map((message) => ({
      ...message, blocks: (message.blocks ?? []).filter((block) => block.type !== "client_task"),
    })) };
  } catch {
    return undefined;
  }
}

function removeConversationCache() {
  if (typeof window !== "undefined") localStorage.removeItem(CONVERSATION_CACHE_KEY);
}

function scheduleConversationCache(state: Pick<OliviaConversationState, "conversationId" | "messages">) {
  if (typeof window === "undefined") return;
  if (cacheTimer) clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => {
    cacheTimer = null;
    if (!state.messages.length && !state.conversationId) return;
    try {
      localStorage.setItem(CONVERSATION_CACHE_KEY, JSON.stringify({
        version: 2,
        conversationId: state.conversationId,
        messages: state.messages,
        savedAt: new Date().toISOString(),
      } satisfies ConversationCache));
    } catch (error) { console.error("[OLIVIA] Suppressed error", error); }
  }, 180);
}

function newId(prefix: string) {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** 설정 카드는 폴더를 직접 고르는 카드다. 휴대폰 화면이나 폴더 선택이 없는 브라우저에서는 쓸 수 없다. */
function canOpenSetupCards() {
  return typeof window !== "undefined" && "showDirectoryPicker" in window
    && useOliviaChatDockStore.getState().activeDockId !== "mobile-os";
}

function notifyAgentCenter(){
  if(typeof window!=="undefined") window.dispatchEvent(new Event("olivia-agent-center-refresh"));
}

function textBlock(text: string): OliviaMessageBlock[] {
  return [{ type: "text", text }];
}

function normalizePersistedMessage(row: any): OliviaV2Message {
  const persistedBlocks = Array.isArray(row.metadata?.blocks) && row.metadata.blocks.length
    ? row.metadata.blocks
    : textBlock(String(row.content || ""));
  const resourceType = String(row.metadata?.resourceType || "");
  const normalizedResourceType = resourceType === "conti" ? "storyboard" : resourceType;
  const resourceId = typeof row.metadata?.resourceId === "string" ? row.metadata.resourceId : "";
  const hasResourceCard = persistedBlocks.some((block: OliviaMessageBlock) => block.type === "resource_card");
  const fallbackReason = typeof row.metadata?.fallbackReason === "string" ? row.metadata.fallbackReason : undefined;
  const blocks: OliviaMessageBlock[] = row.role !== "user" && resourceId && ["quote", "contract", "storyboard", "document"].includes(normalizedResourceType) && !hasResourceCard
    ? [...persistedBlocks, {
      type: "resource_card",
      resourceType: normalizedResourceType,
      resourceId,
      temporaryDocumentId: typeof row.metadata?.temporaryDocumentId === "string" ? row.metadata.temporaryDocumentId : undefined,
      title: typeof row.metadata?.resourceTitle === "string" ? row.metadata.resourceTitle : undefined,
    }]
    : persistedBlocks;
  return {
    id: String(row.id || row.metadata?.clientRequestId || newId("message")),
    clientRequestId: row.metadata?.clientRequestId || row.external_message_id,
    role: row.role === "user" ? "user" : "assistant",
    content: String(row.content || ""),
    blocks,
    createdAt: row.created_at || new Date().toISOString(),
    status: "complete",
    channel: row.channel || row.source || "web",
    externalMessageId: row.external_message_id || undefined,
    deliveryStatus: row.delivery_status || undefined,
    attachments: sanitizeOliviaAttachments(row.metadata?.attachments),
    agentEngine: normalizePersistedAgentEngine(row.metadata?.agentEngine, fallbackReason),
    fallbackReason,
    verifiedWorkSummary: verifiedWorkSummaryFromMetadata(row.metadata) || undefined,
  };
}

// PHASE 4 작업 2(2026-09-25) — guarded 턴(텍스트를 실시간으로 안 흘리는 실행형 요청)은 끝날 때까지
// 화면에 아무것도 안 보이다가 한 번에 나왔다. 새 스트림 이벤트를 만들지 않고, 이미 보내고 있던
// agent_status/tool_start/tool_result를 메시지의 progress 블록에 누적해 타임라인으로 보여준다.
function upsertProgressStep(
  blocks: OliviaMessageBlock[],
  update: (steps: OliviaProgressStep[]) => OliviaProgressStep[],
): OliviaMessageBlock[] {
  const index = blocks.findIndex((block) => block.type === "progress");
  if (index === -1) return [...blocks, { type: "progress", steps: update([]) }];
  const existing = blocks[index] as Extract<OliviaMessageBlock, { type: "progress" }>;
  const next = [...blocks];
  next[index] = { ...existing, steps: update(existing.steps) };
  return next;
}

function appendProgressStatus(blocks: OliviaMessageBlock[], label: string): OliviaMessageBlock[] {
  return upsertProgressStep(blocks, (steps) => appendProgressStep(steps, {
    id: newId("progress"),
    label,
    state: "active",
  }));
}

// tool_start는 agent_status 바로 다음에 전송된다(app/api/olivia/v2/stream/route.ts의 모든 호출
// 지점이 이 순서를 지킨다) — 그래서 새 단계를 만들지 않고, 방금 agent_status가 만든 마지막 active
// 단계에 toolCallId만 매칭용으로 얹는다.
function attachToolCallToProgress(blocks: OliviaMessageBlock[], toolCallId: string, fallbackLabel: string): OliviaMessageBlock[] {
  return upsertProgressStep(blocks, (steps) => attachProgressToolCall(steps, {
    toolCallId,
    fallbackId: newId("progress"),
    fallbackLabel,
  }));
}

function resolveProgressToolResult(blocks: OliviaMessageBlock[], toolCallId: string, success: boolean): OliviaMessageBlock[] {
  return upsertProgressStep(blocks, (steps) => resolveProgressToolCall(steps, toolCallId, success));
}

function closeActiveProgressSteps(blocks: OliviaMessageBlock[], outcome: "complete" | "error"): OliviaMessageBlock[] {
  return upsertProgressStep(blocks, (steps) => finalizeProgressSteps(steps, outcome));
}

function appendTextDelta(messages: OliviaV2Message[], messageId: string, delta: string) {
  return messages.map((message) => {
    if (message.id !== messageId) return message;
    const blocks = [...message.blocks];
    const last = blocks.at(-1);
    if (last?.type === "text") blocks[blocks.length - 1] = { ...last, text: last.text + delta };
    else blocks.push({ type: "text", text: delta });
    return { ...message, content: message.content + delta, blocks };
  });
}

type SetFn = (partial: Partial<OliviaConversationState> | ((state: OliviaConversationState) => Partial<OliviaConversationState>)) => void;

function appendPendingDelta(messageId: string, delta: string) {
  const entry = pendingDeltas.get(messageId) ?? { delta: "", timer: null };
  entry.delta += delta;
  pendingDeltas.set(messageId, entry);
}

function scheduleDeltaFlush(set: SetFn, messageId: string) {
  const entry = pendingDeltas.get(messageId);
  if (!entry || entry.timer) return;
  entry.timer = setTimeout(() => {
    const current = pendingDeltas.get(messageId);
    pendingDeltas.delete(messageId);
    if (current?.delta) set((state) => ({ messages: appendTextDelta(state.messages, messageId, current.delta) }));
  }, 32);
}

// messageId를 넘기면 그 메시지의 버퍼만, 생략하면 남아있는 모든 버퍼를 내보낸다(대화 초기화 등
// 전체 정리가 필요한 지점에서 씀).
function flushPendingDelta(set: SetFn, messageId?: string) {
  const ids = messageId ? [messageId] : Array.from(pendingDeltas.keys());
  for (const id of ids) {
    const entry = pendingDeltas.get(id);
    if (!entry) continue;
    if (entry.timer) clearTimeout(entry.timer);
    pendingDeltas.delete(id);
    if (entry.delta) set((state) => ({ messages: appendTextDelta(state.messages, id, entry.delta) }));
  }
}

async function readEventStream(response: Response, onEvent: (event: OliviaStreamEvent) => void) {
  if (!response.ok || !response.body) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error || "Olivia 응답을 시작하지 못했어요.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const raw = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const dataLine = raw.split("\n").find((line) => line.startsWith("data:"));
      if (dataLine) onEvent(JSON.parse(dataLine.slice(5).trim()) as OliviaStreamEvent);
      boundary = buffer.indexOf("\n\n");
    }
  }
}

export const useOliviaConversationStore = create<OliviaConversationState>((set, get) => ({
  conversationId: undefined,
  messages: [],
  isHydrated: false,
  isSending: false,
  isStreaming: false,
  activeResponseId: undefined,
  agentStatus: undefined,
  pendingWorkspaceOpen: false,
  lastFailedContent: undefined,
  activeTaskSessionId: undefined,
  agentRuns: {},
  draft: "",

  setDraft: (draft) => set({ draft }),
  appendMessage: (message) => set((state) => ({ messages: [...state.messages, message] })),
  updateMessage: (id, updates) => set((state) => ({
    messages: state.messages.map((message) => message.id === id ? { ...message, ...updates } : message),
  })),
  setMessages: (messages) => set({ messages }),
  setSending: (isSending) => set({ isSending }),
  setStreaming: (isStreaming) => set({ isStreaming }),
  setAgentStatus: (agentStatus) => set({ agentStatus }),
  setActiveTaskSessionId: (activeTaskSessionId) => set({ activeTaskSessionId }),
  clearConversation: () => {
    activeController?.abort();
    flushPendingDelta(set);
    set({
      conversationId: undefined,
      messages: [],
      isSending: false,
      isStreaming: false,
      activeResponseId: undefined,
      agentStatus: undefined,
      pendingWorkspaceOpen: false,
      lastFailedContent: undefined,
      activeTaskSessionId: undefined,
      agentRuns: {},
    });
    useOliviaLayoutStore.getState().resetToIdle();
    removeConversationCache();
  },

  hydrate: async () => {
    if (get().isHydrated) return;
    if (!hydrationPromise) {
      hydrationPromise = (async () => {
        const cached = readConversationCache();
        if (cached?.messages.length && !get().messages.length) {
          set({ conversationId: cached.conversationId, messages: cached.messages });
          if (cached.messages.some((message) => message.role === "user")) useOliviaLayoutStore.getState().startConversation();
        }
        try {
          const response = await fetch("/api/olivia/v2/conversation", { cache: "no-store" });
          const data = await response.json();
          if (!response.ok || !data.ok) throw new Error(data.error);
          const persisted = Array.isArray(data.messages) ? data.messages.map(normalizePersistedMessage) : [];
          set((state) => ({
            conversationId: data.conversationId ?? state.conversationId,
            messages: cached?.conversationId && data.conversationId && cached.conversationId !== data.conversationId
              ? persisted
              : mergeConversationMessages(state.messages, persisted),
            isHydrated: true,
          }));
          if (get().messages.some((message) => message.role === "user")) {
            useOliviaLayoutStore.getState().startConversation();
          }
        } catch {
          set({ isHydrated: true });
        } finally {
          hydrationPromise = null;
        }
      })();
    }
    await hydrationPromise;
  },

  refreshConversation: async () => {
    if (refreshPromise) return refreshPromise;
    refreshPromise = (async () => {
      try {
        const response = await fetch("/api/olivia/v2/conversation", { cache: "no-store" });
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error(data.error);
        const persisted = Array.isArray(data.messages) ? data.messages.map(normalizePersistedMessage) : [];
        set((state) => ({
          conversationId: data.conversationId ?? state.conversationId,
          messages: state.conversationId && data.conversationId && state.conversationId !== data.conversationId
            ? persisted
            : mergeConversationMessages(state.messages, persisted),
          isHydrated: true,
        }));
      } finally {
        refreshPromise = null;
      }
    })();
    return refreshPromise;
  },

  startNewConversation: async () => {
    activeController?.abort();
    const response = await fetch("/api/olivia/v2/conversation", { method: "POST" });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "새 대화를 만들지 못했어요.");
    get().clearConversation();
    // 새 대화는 메시지뿐 아니라 화면에서 이어진 고객/문서/작업 연결도 끝낸다. 이전 문서가
    // 다음 요청의 암묵적 대상으로 남으면 안 된다.
    clearOliviaChatContextLink();
    set({ conversationId: data.conversationId });
  },

  sendMessage: async (rawContent, rawAttachments = []) => {
    const attachments = sanitizeOliviaAttachments(rawAttachments);
    const content = rawContent.trim() || (attachments.length ? "첨부파일을 확인해줘." : "");
    if (!content || get().isSending) return;
    // "해줘"/"그냥해"처럼 키워드 없는 짧은 후속 확인 메시지만 보고 도구 목록을 고르면(server의
    // selectOliviaTools) 방금 전 메시지("견적서 만들어줘")에서 이미 정해진 주제(견적)의 도구가
    // 통째로 빠져서, 모델이 "그 도구가 연결되어 있지 않다"고 지어내는 사고가 있었다(2026-08-24
    // 사용자 리포트) — 직전 사용자 메시지 최근 2개를 같이 보내 주제가 이어지게 한다.
    const recentUserText = get().messages
      .filter((m) => m.role === "user")
      .slice(-2)
      .map((m) => m.content)
      .join(" ");
    const clientRequestId = newId("request");
    const userMessage: OliviaV2Message = {
      id: clientRequestId,
      clientRequestId,
      role: "user",
      content,
      blocks: textBlock(content),
      createdAt: new Date().toISOString(),
      status: "complete",
      attachments,
    };
    const responseId = newId("response");
    const assistantMessage: OliviaV2Message = {
      id: responseId,
      role: "assistant",
      content: "",
      blocks: [],
      createdAt: new Date().toISOString(),
      status: "streaming",
    };
    set((state) => ({
      messages: [...state.messages, userMessage, assistantMessage],
      isSending: true,
      isStreaming: true,
      activeResponseId: responseId,
      agentStatus: "생각 중…",
      pendingWorkspaceOpen: false,
      lastFailedContent: undefined,
    }));
    useOliviaLayoutStore.getState().startConversation();

    const requestController = new AbortController();
    activeController = requestController;
    let requestTimedOut = false;
    let lastAgentStatus = "응답 생성";
    // PHASE 4 작업 2 R3(2026-09-25) — 마지막 이벤트 이후 3초 넘게 아무 일도 없는데 아직 텍스트가
    // 하나도 안 나왔으면(도구는 다 끝났는데 최종 답변 생성이 오래 걸리는 구간) "정리하는 중…"을
    // 보여준다. 서버 타이밍을 새로 계측하지 않고 클라이언트가 관찰한 침묵 시간만 쓴다.
    let cleanupWatchdog: ReturnType<typeof setTimeout> | null = null;
    const requestWatchdog = setTimeout(() => {
      requestTimedOut = true;
      requestController.abort();
    }, OLIVIA_CHAT_REQUEST_TIMEOUT_MS);
    try {
      const pathname = typeof location !== "undefined" ? location.pathname : undefined;
      const backgroundJobs = Object.values(useBackgroundJobsStore.getState().jobs);
      const finished = new Set(backgroundJobs.filter((job) => job.status === "done").map((job) => job.id));
      for (const message of get().messages.slice(-60)) {
        for (const block of message.blocks) {
          if (block.type === "bridge_photo_job" && block.job.kind === "local" && readFinishedBridgeChatJob(block.job.id)?.state === "done") {
            finished.add(block.job.id);
          }
        }
      }
      const context = {
        ...getOliviaContextSnapshot(pathname),
        runningBridgePhotoJobs: backgroundJobs.filter((job) => job.cancelable && job.status === "running").map((job) => job.id),
        finishedBridgePhotoJobs: [...finished].slice(-30),
      };
      if (context.bridgeSelection) {
        const synced = await flushBridgeSelectionWrites(context.bridgeSelection.folderKey);
        context.bridgeSelection = { ...context.bridgeSelection, syncPending: context.bridgeSelection.syncPending || !synced };
      }
      const response = await fetch("/api/olivia/v2/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: get().conversationId,
          clientRequestId,
          responseId,
          message: content,
          attachments,
          recentUserText,
          context,
          pageContext: buildOliviaPageContext(pathname),
          canOpenCards: canOpenSetupCards(),
          mobile: useOliviaChatDockStore.getState().activeDockId === "mobile-os" || document.querySelector("[data-olivia-mobile-shell]") !== null,
        }),
        signal: requestController.signal,
      });
      const resetCleanupWatchdog = () => {
        if (cleanupWatchdog) clearTimeout(cleanupWatchdog);
        cleanupWatchdog = setTimeout(() => {
          const current = get().messages.find((message) => message.id === responseId);
          if (!current || current.status !== "streaming" || current.content) return;
          set((state) => ({
            messages: state.messages.map((message) => message.id === responseId
              ? { ...message, blocks: appendProgressStatus(message.blocks, "정리하는 중…") }
              : message),
          }));
        }, 3_000);
      };
      await readEventStream(response, (event) => {
        resetCleanupWatchdog();
        if (event.type === "message_start") {
          set({ conversationId: event.conversationId ?? get().conversationId, activeResponseId: event.messageId });
        } else if (event.type === "text_delta") {
          appendPendingDelta(responseId, event.delta);
          scheduleDeltaFlush(set, responseId);
        } else if (event.type === "agent_status") {
          lastAgentStatus = event.status.replace(/[…\s]+$/g, "") || "응답 생성";
          set((state) => ({
            agentStatus: event.status,
            messages: state.messages.map((message) => message.id === responseId
              ? { ...message, blocks: appendProgressStatus(message.blocks, event.status) }
              : message),
          }));
        } else if (event.type === "tool_start") {
          if (WORKSPACE_OPENING_TOOLS.has(event.tool)) set({ pendingWorkspaceOpen: true });
          set((state) => ({
            messages: state.messages.map((message) => message.id === responseId
              ? { ...message, blocks: attachToolCallToProgress(message.blocks, event.toolCallId, lastAgentStatus) }
              : message),
          }));
        } else if (event.type === "tool_result") {
          set((state) => ({
            messages: state.messages.map((message) => message.id === responseId
              ? { ...message, blocks: resolveProgressToolResult(message.blocks, event.toolCallId, event.success) }
              : message),
          }));
          notifyAgentCenter();
          if (event.success && (event.tool === "complete_contract" || event.tool === "complete_conti_v2")) {
            const completion = event.result && typeof event.result === "object" && !Array.isArray(event.result)
              ? event.result as { workflowRunId?: unknown }
              : undefined;
            if (typeof completion?.workflowRunId === "string") {
              notifyCoreSnapshotUpdated(completion.workflowRunId);
            }
          }
          const toolName = event.tool.replace(/^mcp_olivia_/, "").replaceAll(".", "_");
          if (event.success && CALENDAR_MUTATION_TOOLS.has(toolName) && typeof window !== "undefined") {
            const result = event.result && typeof event.result === "object" && !Array.isArray(event.result)
              ? event.result as { taskId?: string; resourceId?: string }
              : {};
            window.dispatchEvent(new CustomEvent("olivia-calendar-updated", {
              detail: { tool: toolName, taskId: result.taskId || result.resourceId },
            }));
          }
          // "그거 다시 해줘"/"그것도" 같은 팔로우업이 방금 실행된 도구를 가리킬 수 있게, 성공한
          // 도구 호출마다 마지막 도구를 기록한다(open_feature처럼 순수 조회성 도구는 다음 요청의
          // 참조 대상으로 삼기엔 약하지만, 실패보다 기록해두는 쪽이 더 유용해서 성공 시 전부 기록).
          if (event.success) useOliviaContextStore.getState().setLastToolIntent(event.tool);
          const resource = event.success ? resourceReferenceFromToolResult(event.tool, event.result) : null;
          if (resource) {
            const workspace = resource.resourceType === "storyboard" ? "conti" : resource.resourceType;
            useOliviaContextStore.getState().setWorkspace(workspace, resource.resourceId);
            useOliviaContextStore.getState().setCurrentDocument(resource.resourceId, workspace, resource.title);
            set((state) => ({
              messages: state.messages.map((message) => message.id === responseId && !message.blocks.some((block) => block.type === "resource_card" && block.resourceId === resource.resourceId)
                ? { ...message, blocks: [...message.blocks, { type: "resource_card", resourceType: resource.resourceType, resourceId: resource.resourceId, temporaryDocumentId: resource.temporaryDocumentId, title: resource.title, summary: resource.summary }] }
                : message),
            }));
            if (typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("olivia-resource-updated", { detail: resource }));
            }
          } else if (event.success && typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("olivia-resource-updated", { detail: { tool: event.tool } }));
          }
          // 문서를 열었거나(open_document) 검색 결과가 1건으로 확실하면(search_documents) "이
          // 문서"/"여기에"류 후속 요청이 다시 검색하지 않고 바로 그 문서를 가리키도록 기록한다.
          if (event.success && event.tool === "open_document") {
            const data = event.result as { resourceId?: string; workspace?: string; hospitalName?: string } | undefined;
            if (data?.resourceId) useOliviaContextStore.getState().setCurrentDocument(data.resourceId, data.workspace, data.hospitalName);
          }
          if (event.success && event.tool === "search_documents") {
            const data = event.result as { matched?: boolean; documents?: Array<{ id: string; sourceId?: string; type: string; title: string }> } | undefined;
            if (data?.matched && data.documents?.[0]) {
              const doc = data.documents[0];
              useOliviaContextStore.getState().setCurrentDocument(doc.id, doc.type, doc.title);
              const resourceType = doc.type === "quote" || doc.type === "contract" || doc.type === "storyboard"
                ? doc.type
                : "document";
              const resourceId = doc.sourceId || doc.id.split(":").slice(1).join(":") || doc.id;
              set((state) => ({
                messages: state.messages.map((message) => message.id === responseId && !message.blocks.some((block) => block.type === "resource_card" && block.resourceId === resourceId)
                  ? {
                      ...message,
                      blocks: [...message.blocks, {
                        type: "resource_card",
                        resourceType,
                        resourceId,
                        title: doc.title,
                        summary: "문서 열기",
                      }],
                    }
                  : message),
              }));
            }
          }
          if (event.success && (event.tool === "start_task_session" || event.tool === "continue_task_session")) {
            const sessionId = (event.result as { sessionId?: string } | undefined)?.sessionId;
            if (sessionId) set({ activeTaskSessionId: sessionId });
          } else if (event.success && event.tool === "pause_task_session") {
            set({ activeTaskSessionId: undefined });
          }
        } else if (event.type === "calendar_updated") {
          if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("olivia-calendar-updated"));
        } else if (event.type === "bridge_photo_block" || event.type === "choice_block") {
          // 모아 둔 글자를 먼저 붙여야 버튼이 질문 아래에 온다.
          flushPendingDelta(set, responseId);
          set((state) => ({ messages: state.messages.map((message) => message.id === responseId
            ? { ...message, blocks: [...message.blocks, event.block] } : message) }));
        } else if (event.type === "ui_action") {
          if (event.action.type === "CANCEL_BRIDGE_PHOTO_JOB") {
            const jobs = useBackgroundJobsStore.getState();
            const job = jobs.jobs[event.action.jobId];
            if (job?.status === "running" && job.cancelable) jobs.cancelJob(job.id);
          } else if (event.action.type === "OPEN_PHOTO_TOOL_COMMAND") {
            const { target, command, task } = event.action;
            const desktop = useOliviaDesktopStore.getState();
            const conversation = get().conversationId;
            const report = (text?: string) => {
              if (!text) return;
              if (task) {
                reportBridgeChatJob(task, "error", task.task === "raw-match" ? "실행할 수 없어요: " + text : text);
                return;
              }
              if (get().conversationId !== conversation) return;
              get().appendMessage({
                id: crypto.randomUUID(), role: "assistant", content: text, blocks: [{ type: "text", text }],
                createdAt: new Date().toISOString(), status: "complete",
              });
            };
            if (findOpenPhotoTool(target) && desktop.windows[target.windowId] && !desktop.windows[target.windowId].minimized) {
              if (desktop.activeWindowId !== target.windowId) desktop.focusWindow(target.windowId);
              if (command !== "focus") void sendOpenPhotoToolCommand(target, command, task).then(report)
                .catch(() => report("작업 창에서 실행 상태를 확인해 주세요."));
            } else report("작업 창이 닫혔거나 폴더가 바뀌었습니다. 작업 폴더를 확인해 주세요.");
          } else if (event.action.type === "BRIDGE_PHOTO_FEEDBACK") {
            const { blocks } = event.action;
            set((state) => ({ messages: state.messages.map((message) => message.id === responseId
              ? { ...message, blocks: [...message.blocks, ...blocks] } : message) }));
          } else if (event.action.type === "REQUEST_APPROVAL") {
            const approval = event.action;
            set((state) => ({ messages: state.messages.map((message) => message.id === responseId ? {
              ...message,
              blocks: [...message.blocks, { type: "approval", approvalId: approval.approvalId, summary: approval.summary, toolName: approval.toolName, toolInput: approval.toolInput, confirmLabel: approval.confirmLabel, state: "pending" }],
            } : message) }));
          } else if (event.action.type === "DOWNLOAD_QUOTE_PDF") {
            // 현재 QuoteBuilder의 저장되지 않은 편집 상태를 먼저 저장한 뒤 canonical print route로
            // native PDF를 생성해야 하므로 다운로드는 열린 QuoteBuilder의 downloadPdf()가 이어서
            // 처리한다. 서버 tool의 success:true는 "요청을 접수했다"는 뜻이고, 진짜 성공/실패는
            // render API 다운로드가 끝난 뒤에만 확정된다.
            // executeOliviaAction으로 안 보내는 이유는 actionRouter.ts가 이 스토어를 다시
            // import하면 순환 참조가 되기 때문 — REQUEST_APPROVAL/OPEN_CLIENT_TASK와 같은
            // 이유로 여기서 가로챈다. PDF 생성은 수 초 걸릴 수 있어 원래 스트리밍 메시지가 이미
            // 끝났을 수 있으므로, 결과는 새 assistant 메시지로 따로 보고한다.
            const handler = useQuoteStore.getState().pdfHandler;
            if (!handler) {
              get().appendMessage({
                id: crypto.randomUUID(),
                role: "assistant",
                content: "지금 열려 있는 견적서가 없어서 PDF를 만들지 못했어요.",
                blocks: [{ type: "text", text: "지금 열려 있는 견적서가 없어서 PDF를 만들지 못했어요." }],
                createdAt: new Date().toISOString(),
                status: "complete",
              });
            } else {
              void handler().then((result) => {
                const text = result.success
                  ? "현재 견적서 기준으로 PDF 다운로드를 완료했어요."
                  : (result.error || "PDF 생성에 실패했어요.");
                get().appendMessage({
                  id: crypto.randomUUID(),
                  role: "assistant",
                  content: text,
                  blocks: [{ type: "text", text }],
                  createdAt: new Date().toISOString(),
                  status: "complete",
                });
              });
            }
          } else if (event.action.type === "DOWNLOAD_CONTRACT_PDF") {
            // DOWNLOAD_QUOTE_PDF와 정확히 같은 이유·패턴(2026-08-30, PHASE 3).
            const handler = useContractPdfHandlerStore.getState().pdfHandler;
            if (!handler) {
              get().appendMessage({
                id: crypto.randomUUID(),
                role: "assistant",
                content: "지금 열려 있는 계약서가 없어서 PDF를 만들지 못했어요.",
                blocks: [{ type: "text", text: "지금 열려 있는 계약서가 없어서 PDF를 만들지 못했어요." }],
                createdAt: new Date().toISOString(),
                status: "complete",
              });
            } else {
              void handler().then((result) => {
                const text = result.success
                  ? "현재 계약서 기준으로 PDF 다운로드를 완료했어요."
                  : (result.error || "PDF 생성에 실패했어요.");
                get().appendMessage({
                  id: crypto.randomUUID(),
                  role: "assistant",
                  content: text,
                  blocks: [{ type: "text", text }],
                  createdAt: new Date().toISOString(),
                  status: "complete",
                });
              });
            }
          } else if (event.action.type === "RENAME_PHOTO_SCENE" || event.action.type === "MERGE_PHOTO_SCENES" || event.action.type === "SPLIT_PHOTO_SCENE") {
            // DOWNLOAD_*_PDF와 동일한 순환참조 회피 패턴(PHASE 4, 2026-08-30) — 지금 열려 있는
            // PhotoSortingWorkspace가 usePhotoClassificationActionsStore에 등록해 둔 함수를
            // 여기서 직접 호출한다. 등록된 게 없으면 "지금 열려 있는 사진 분류 화면이 없다"는 뜻.
            const actions = usePhotoClassificationActionsStore.getState().actions;
            let text: string;
            if (!actions) {
              text = "지금 열려 있는 사진 분류 화면이 없어서 실행하지 못했어요.";
            } else if (event.action.type === "RENAME_PHOTO_SCENE") {
              const ok = actions.renameScene(event.action.sceneIndex, event.action.newName);
              text = ok ? `${event.action.sceneIndex + 1}번 씬 이름을 "${event.action.newName}"으로 바꿨어요.` : "씬 이름을 바꾸지 못했어요.";
            } else if (event.action.type === "MERGE_PHOTO_SCENES") {
              actions.mergeScenes(event.action.sceneIndexA, event.action.sceneIndexB);
              text = `${event.action.sceneIndexA + 1}번과 ${event.action.sceneIndexB + 1}번 씬을 합쳤어요.`;
            } else {
              actions.splitScene(event.action.sceneIndex, event.action.offset);
              text = `${event.action.sceneIndex + 1}번 씬을 분리했어요.`;
            }
            get().appendMessage({
              id: crypto.randomUUID(),
              role: "assistant",
              content: text,
              blocks: [{ type: "text", text }],
              createdAt: new Date().toISOString(),
              status: "complete",
            });
          } else if (event.action.type === "START_AI_PHOTO_CLASSIFICATION") {
            // AI 사진 분류 2.0(스펙 §35/36) — RENAME/MERGE/SPLIT_PHOTO_SCENE과 같은 가로채기
            // 패턴이지만 이건 비동기(네트워크 호출 포함)라, 완료를 기다린 뒤 실제 결과
            // (fieldScenes가 실제로 생겼는지)로만 "분류했다"고 말한다(스펙 §37/44).
            const actions = usePhotoClassificationActionsStore.getState().actions;
            if (!actions) {
              get().appendMessage({
                id: crypto.randomUUID(),
                role: "assistant",
                content: "지금 열려 있는 사진 분류 화면이 없어서 실행하지 못했어요. 먼저 사진 분류 화면을 열고 폴더를 선택해주세요.",
                blocks: [{ type: "text", text: "지금 열려 있는 사진 분류 화면이 없어서 실행하지 못했어요. 먼저 사진 분류 화면을 열고 폴더를 선택해주세요." }],
                createdAt: new Date().toISOString(),
                status: "complete",
              });
            } else {
              void actions.startAiClassification().then((result) => {
                const text = result.ok
                  ? `AI 자동 분류를 실행했어요. Scene ${result.sceneCount ?? 0}개로 나왔어요 — 화면에서 검토 후 실행해주세요.`
                  : (result.reason || "폴더가 선택되지 않아서 실행하지 못했어요. 화면에서 폴더를 먼저 선택해주세요.");
                get().appendMessage({
                  id: crypto.randomUUID(),
                  role: "assistant",
                  content: text,
                  blocks: [{ type: "text", text }],
                  createdAt: new Date().toISOString(),
                  status: "complete",
                });
              });
            }
          } else if (event.action.type === "REFINE_PHOTO_CLASSIFICATION") {
            // 자연어 요청을 화이트리스트 override로 파싱해 현재 프로필에 반영한다(스펙 §20/40).
            // 이미 한 번 분류된 상태였다면 다시 분류까지 실행되므로(PhotoSortingWorkspace.tsx의
            // submitAiNlRequest), 그 결과(fieldScenes)가 실제로 있을 때만 "다시 분류했다"고 말한다.
            const actions = usePhotoClassificationActionsStore.getState().actions;
            if (!actions) {
              get().appendMessage({
                id: crypto.randomUUID(),
                role: "assistant",
                content: "지금 열려 있는 사진 분류 화면이 없어서 반영하지 못했어요. 먼저 사진 분류 화면을 열어주세요.",
                blocks: [{ type: "text", text: "지금 열려 있는 사진 분류 화면이 없어서 반영하지 못했어요. 먼저 사진 분류 화면을 열어주세요." }],
                createdAt: new Date().toISOString(),
                status: "complete",
              });
            } else {
              void actions.submitNlRequest(event.action.message).then((result) => {
                const text = result.sceneCount && result.sceneCount > 0
                  ? `요청하신 기준을 반영해서 다시 분류했어요. Scene ${result.sceneCount}개로 나왔어요.`
                  : "요청하신 기준을 추천 조건에 반영했어요. 화면에서 확인 후 [AI 자동 분류 시작]을 눌러주세요.";
                get().appendMessage({
                  id: crypto.randomUUID(),
                  role: "assistant",
                  content: text,
                  blocks: [{ type: "text", text }],
                  createdAt: new Date().toISOString(),
                  status: "complete",
                });
              });
            }
          } else if (event.action.type === "OPEN_CLIENT_TASK") {
            // 채팅 안에서 실제 작업을 끝까지 수행하는 카드(예: 셀렉 매칭) — approval과 동일하게
            // 여기서 미리 가로채 메시지에 블록을 추가한다. 실시간 진행 상태는 도구별 client-only
            // 스토어가 갖고(Inline Tool Registry, lib/olivia/inline-tools), 이 블록은 flowId
            // 참조만 들고 있다. 같은 task가 이미 in_progress면 새로 시작하지 않고 안내만 한다.
            const openTask = event.action;
            const definition = getInlineTool(openTask.task);
            if (hasInProgressInlineTool(get().messages, openTask.task)) {
              const notice = definition?.duplicateRunMessage ?? "현재 작업이 진행 중입니다. 완료 후 다시 시도해주세요.";
              get().appendMessage({
                id: crypto.randomUUID(),
                role: "assistant",
                content: notice,
                blocks: [{ type: "text", text: notice }],
                createdAt: new Date().toISOString(),
                status: "complete",
              });
            } else {
              definition?.onStart?.(openTask.flowId, openTask.initialData);
              // pending이 아니라 in_progress로 바로 시작한다 — 카드가 뜬 순간부터 이미 Tool
              // Session이 시작된 것으로 본다. pending으로 두면 사용자가 첫 화면(모드 선택)에서
              // 아직 아무 버튼도 안 눌렀을 때 같은 요청을 또 하면 위 중복 감지(hasInProgressInlineTool)를
              // 통과하지 못해 카드가 중복 생성될 수 있었다. quote_preview처럼 완료 개념이 없는
              // 상시-live 카드는 definition.initialState로 "done"을 지정해 이 기본값을 우회한다.
              const initialState = definition?.initialState ?? "in_progress";
              set((state) => ({ messages: state.messages.map((message) => message.id === responseId ? {
                ...message,
                blocks: [...message.blocks, { type: "client_task", flowId: openTask.flowId, task: openTask.task, state: initialState }],
              } : message) }));
            }
          } else {
            if (event.action.type === "OPEN_WORKSPACE" || event.action.type === "SWITCH_WORKSPACE") set({ pendingWorkspaceOpen: false });
            executeOliviaAction(event.action);
          }
        } else if (event.type.startsWith("run_")) {
          const runEvent=event as Extract<OliviaStreamEvent,{type:"run_created"|"run_updated"|"run_step_updated"|"run_waiting_approval"|"run_completed"|"run_failed"}>;
          set((state)=>({agentRuns:{...state.agentRuns,[runEvent.run.id]:{...state.agentRuns[runEvent.run.id],...runEvent.run}}}));
          notifyAgentCenter();
        } else if (event.type === "message_complete") {
          flushPendingDelta(set, responseId);
          if (event.resolvedContext) {
            useOliviaContextStore.getState().setContextLink(event.resolvedContext);
          }
          set((state) => ({
            messages: state.messages.map((message) => message.id === responseId
              ? {
                ...message,
                status: "complete",
                agentEngine: event.agentEngine,
                fallbackReason: event.fallbackReason,
                verifiedWorkSummary: event.verifiedWorkSummary,
                content: event.finalText ?? message.content,
                // 일반 상태 단계는 done으로 닫되, tool_result가 누락된 도구 단계는 성공으로
                // 오인하지 않고 error로 닫는다.
                blocks: closeActiveProgressSteps(
                  event.finalText === undefined || event.finalText === message.content
                    ? message.blocks
                    : [...message.blocks.filter((block) => block.type !== "text"), { type: "text", text: event.finalText }],
                  "complete",
                ),
              }
              : message),
          }));
        } else if (event.type === "error") {
          throw new Error(event.message);
        }
      });
    } catch (error) {
      flushPendingDelta(set, responseId);
      if ((error as any)?.name === "AbortError") {
        if (requestTimedOut) {
          const timeoutMessage = `응답 시간이 초과되었습니다. 멈춘 단계: ${lastAgentStatus}`;
          set((state) => ({
            messages: state.messages.map((message) => message.id === responseId
              ? {
                ...message,
                status: "error",
                content: [message.content, timeoutMessage].filter(Boolean).join("\n"),
                blocks: [...closeActiveProgressSteps(message.blocks, "error"), { type: "error", message: timeoutMessage, retryable: true }],
              }
              : message),
            lastFailedContent: content,
          }));
        } else {
          set((state) => ({ messages: state.messages.map((message) => message.id === responseId
            ? { ...message, status: "stopped", blocks: closeActiveProgressSteps(message.blocks, "error") }
            : message) }));
        }
      } else {
        const failureMessage = visibleChatFailure(error);
        set((state) => ({
          messages: state.messages.map((message) => message.id === responseId
            ? { ...message, status: "error", blocks: [...closeActiveProgressSteps(message.blocks, "error"), { type: "error", message: failureMessage, retryable: true }] }
            : message),
          lastFailedContent: content,
        }));
      }
    } finally {
      clearTimeout(requestWatchdog);
      if (cleanupWatchdog) clearTimeout(cleanupWatchdog);
      if (activeController === requestController) activeController = null;
      // 도구가 실패했거나 응답이 중단되면 OPEN_WORKSPACE가 끝내 안 올 수 있다 — 스켈레톤이
      // 영원히 남지 않도록 스트림이 끝나는 시점에 항상 정리한다.
      set({ isSending: false, isStreaming: false, activeResponseId: undefined, agentStatus: undefined, pendingWorkspaceOpen: false });
    }
  },

  stopResponse: () => activeController?.abort(),
  retryLast: async () => {
    const content = get().lastFailedContent;
    if (content) await get().sendMessage(content);
  },
  approveAction: async (approvalId, toolName, toolInput) => {
    set({ agentStatus: "승인한 작업을 처리하는 중…" });
    try {
      const pathname = typeof location !== "undefined" ? location.pathname : undefined;
      const response = await fetch("/api/olivia/v2/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approvalId, toolName, toolInput, conversationId: get().conversationId, context: getOliviaContextSnapshot(pathname) }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.ok) throw new Error(payload.error || "승인 작업에 실패했어요.");
      for (const action of payload.uiActions || []) executeOliviaAction(action);
      notifyAgentCenter();
      set((state) => ({ messages: state.messages.map((message) => ({ ...message, blocks: message.blocks.map((block) => block.type === "approval" && block.approvalId === approvalId ? { ...block, state: "approved" as const } : block) })) }));
      await get().refreshConversation();
    } catch {
      set((state) => ({ messages: state.messages.map((message) => ({ ...message, blocks: message.blocks.map((block) => block.type === "approval" && block.approvalId === approvalId ? { ...block, state: "error" as const } : block) })) }));
      await get().refreshConversation().catch(() => undefined);
    } finally {
      set({ agentStatus: undefined });
    }
  },
  cancelApproval: async (approvalId) => {
    try {
      const response = await fetch("/api/olivia/v2/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ approvalId, decision: "reject", conversationId: get().conversationId }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.ok) throw new Error(payload.error || "취소하지 못했어요.");
      set((state) => ({ messages: state.messages.map((message) => ({ ...message, blocks: message.blocks.map((block) => block.type === "approval" && block.approvalId === approvalId ? { ...block, state: "cancelled" as const } : block) })) }));
      await get().refreshConversation();
    } catch {
      set((state) => ({ messages: state.messages.map((message) => ({ ...message, blocks: message.blocks.map((block) => block.type === "approval" && block.approvalId === approvalId ? { ...block, state: "error" as const } : block) })) }));
    }
  },
  setClientTaskBlockState: (flowId, blockState) => set((state) => ({ messages: state.messages.map((message) => ({ ...message, blocks: message.blocks.map((block) => block.type === "client_task" && block.flowId === flowId ? { ...block, state: blockState } : block) })) })),

  confirmShootConfirmation: async (insightId) => {
    const mark = (state: "confirmed" | "error") => set((current) => ({
      messages: current.messages.map((message) => ({
        ...message,
        blocks: message.blocks.map((block) => block.type === "shoot_confirm" && block.insightId === insightId ? { ...block, state } : block),
      })),
    }));
    try {
      const response = await fetch(`/api/olivia/shoot-confirmations/${insightId}/confirm`, { method: "POST" });
      const payload = await response.json();
      if (!response.ok || !payload.ok) throw new Error(payload.error || "다음 단계로 넘기지 못했어요.");
      mark("confirmed");
    } catch {
      mark("error");
    }
  },
  snoozeShootConfirmation: async (insightId) => {
    const mark = (state: "snoozed" | "error") => set((current) => ({
      messages: current.messages.map((message) => ({
        ...message,
        blocks: message.blocks.map((block) => block.type === "shoot_confirm" && block.insightId === insightId ? { ...block, state } : block),
      })),
    }));
    try {
      const response = await fetch(`/api/olivia/insights/${insightId}/dismiss`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason: "아직 촬영 전/확인 전" }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.ok) throw new Error(payload.error || "미루지 못했어요.");
      mark("snoozed");
    } catch {
      mark("error");
    }
  },
}));

useOliviaConversationStore.subscribe((state, previous) => {
  if (state.messages !== previous.messages || state.conversationId !== previous.conversationId) {
    scheduleConversationCache({ conversationId: state.conversationId, messages: state.messages });
  }
});
