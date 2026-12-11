import type { SupabaseClient } from "@supabase/supabase-js";
import type { AssistantChannel } from "@/lib/assistant/types";
import { BrainUnavailableError, hermesProvider, isBrainFallbackSafe } from "@/lib/assistant/brain";
import { mergeAssistantConversationMetadata } from "@/lib/assistant/conversations/service";
import { buildHermesRuntime, resourceSessionMetadata } from "@/lib/hermes/runtimeContext";
import { isClientSearchRequest, isMutationIntent, isUiExecutionIntent } from "@/lib/hermes/client";
import { readHermesVerifiedWork } from "@/lib/hermes/toolAudit";
import { resolveUiActions } from "@/lib/olivia/agent/uiActionResolvers";
import {
  pendingActionBlock,
  pendingActionFromUiAction,
  type OliviaPendingAction,
} from "@/lib/olivia/conversation/dialogueState";
import { resolveHermesFinalText } from "@/lib/olivia/conversation/response";
import type { listActiveMemories } from "@/lib/olivia/memory/repository";
import { toHermesMemoryEntry } from "@/lib/olivia/memory/format";
import { resolveHermesDisplayText } from "@/lib/olivia/output/hermesDisplayText";
import { OLIVIA_FALLBACK_MESSAGES } from "@/lib/olivia/output/errorMessages";
import { createStreamingScriptGuard } from "@/lib/olivia/output/scriptSanitizer";
import { isToolExecutionMiss } from "@/lib/olivia/v2/executionIntent";
import type { OliviaContextSnapshot, OliviaStreamEvent, OliviaToolResult } from "@/lib/olivia/v2/types";
import type { ConversationMessage } from "@/lib/olivia/v2/stream/contextPrompt";
import { resourceMetadataFromTool } from "@/lib/olivia/v2/stream/resourceMetadata";
import { flushTextAsDeltas } from "@/lib/olivia/v2/stream/scriptGuard";
import { toolStatus } from "@/lib/olivia/v2/stream/toolStatusLabels";
import { isReadOnlyOliviaTool } from "@/lib/olivia/v2/toolSelection";
import { summarizeVerifiedWork, verifiedWorkFromTool } from "@/lib/olivia/v2/verifiedWork";

export type ChatRouteLabel = "HERMES" | "FALLBACK" | "LEGACY_GPT" | "DIRECT_TOOL";

type HermesTurnInput = {
  db: SupabaseClient;
  ownerId: string;
  conversationId: string;
  effectiveContext: OliviaContextSnapshot;
  messageChannel: AssistantChannel;
  today: string;
  message: string;
  history: ConversationMessage[];
  historyHint?: string;
  replyContext?: Record<string, unknown>;
  taughtMemories: Awaited<ReturnType<typeof listActiveMemories>>;
  compactSummary?: string;
  photoDirectTurn: boolean;
  requestId: string;
  requestClass: string;
  selectedToolCount: number;
  signal: AbortSignal;
  messageId: string;
  send: (event: OliviaStreamEvent) => void;
  saveTurnAssistant: (content: string, metadata: Record<string, unknown>) => Promise<unknown>;
  onRouteState: (state: {
    activeAgentEngine: "hermes" | "legacy";
    chatRouteLabel: ChatRouteLabel;
    fallbackReason?: string;
  }) => void;
  onResolvedContext: (context: {
    clientId?: string;
    clientName?: string;
    clientSelectedAt?: string;
    clientSource?: "screen" | "conversation" | "explicit";
    projectId?: string;
    projectName?: string;
  }) => void;
  onFirstToken: (elapsedMs: number) => void;
};

export type HermesTurnResult = {
  handled: boolean;
  fallbackReason?: string;
};

/** Runs the Hermes turn. Only a failure before output or tools can return to local rules. */
export async function runHermesTurn(input: HermesTurnInput): Promise<HermesTurnResult> {
  const {
    db,
    ownerId,
    conversationId,
    effectiveContext,
    messageChannel,
    today,
    message,
    history,
    historyHint,
    replyContext,
    taughtMemories,
    compactSummary,
    photoDirectTurn,
    requestId,
    requestClass,
    selectedToolCount,
    signal,
    messageId,
    send,
    saveTurnAssistant,
    onRouteState,
    onResolvedContext,
    onFirstToken,
  } = input;

  send({ type: "agent_status", status: "Olivia가 요청을 확인하는 중…" });
  const hermesRuntime = buildHermesRuntime({
    snapshot: effectiveContext,
    channel: messageChannel,
    today,
    message,
    history: historyHint ? [...history, { role: "assistant", content: historyHint }] : history,
    replyContext,
    memories: taughtMemories.map(toHermesMemoryEntry),
    compactConversationSummary: compactSummary,
  });
  onResolvedContext(hermesRuntime.resolvedContext);
  const hermesContextSnapshot: OliviaContextSnapshot = {
    ...effectiveContext,
    activeClientId: hermesRuntime.context.activeClientId,
    activeClientName: hermesRuntime.context.activeClientName,
    activeClientSelectedAt: hermesRuntime.context.activeClientSelectedAt,
    activeClientSource: hermesRuntime.context.activeClientSource,
    activeProjectId: hermesRuntime.context.activeProjectId,
    activeResourceId: hermesRuntime.context.activeResourceId,
  };
  let hermesStartedOutput = false;
  let hermesResponseReceived = false;
  const mutationRequested = isMutationIntent(message);
  const guardedResponse = photoDirectTurn
    || isClientSearchRequest(message)
    || mutationRequested
    || isUiExecutionIntent(message);
  const scriptGuard = createStreamingScriptGuard();
  let liveStreamedText = "";
  let anyLiveDeltaSent = false;

  try {
    const hermesResult = await hermesProvider.chat({
      message,
      history: hermesRuntime.history,
      conversationId,
      requestId,
      context: hermesRuntime.context,
      signal,
      callbacks: {
        onFirstTextDelta: onFirstToken,
        onTextDelta: guardedResponse ? () => undefined : (delta: string) => {
          const releasable = scriptGuard.push(delta);
          if (!releasable) return;
          send({ type: "text_delta", messageId, delta: releasable });
          liveStreamedText += releasable;
          anyLiveDeltaSent = true;
        },
        onToolStart: (tool, toolCallId) => {
          hermesStartedOutput = true;
          send({ type: "agent_status", status: toolStatus(tool.replace(/^mcp_olivia_/, "")) });
          send({ type: "tool_start", tool, toolCallId });
        },
        onToolResult: (record) => {
          hermesStartedOutput = true;
          send({
            type: "tool_result",
            tool: record.name,
            toolCallId: record.id,
            success: record.success,
            result: record.data ?? record.result
              ?? (record.error ? { success: false, error: record.error, code: record.code } : undefined),
          });
        },
      },
    });
    hermesResponseReceived = true;

    if (!guardedResponse) {
      const tail = scriptGuard.flush();
      if (tail) {
        send({ type: "text_delta", messageId, delta: tail });
        liveStreamedText += tail;
        anyLiveDeltaSent = true;
      }
    }
    if (hermesResult.type !== "message") {
      throw new Error("Hermes Brain이 지원하지 않는 응답 형식을 반환했습니다.");
    }
    const rawResourceMetadata = hermesResult.toolCalls.reduce<Record<string, unknown>>((current, call) => {
      if (!call.success || !call.data || typeof call.data !== "object") return current;
      return {
        ...current,
        ...resourceMetadataFromTool(
          call.name,
          call.data as Record<string, unknown>,
          call.resourceType,
          call.resourceId,
        ),
      };
    }, {});
    const resourceMetadata = resourceSessionMetadata(
      rawResourceMetadata as Parameters<typeof resourceSessionMetadata>[0],
    );
    let nextPendingAction: OliviaPendingAction | undefined;
    for (const call of hermesResult.toolCalls) {
      if (!call.success) continue;
      if (call.uiActions?.length) {
        for (const action of call.uiActions) {
          send({ type: "ui_action", action });
          nextPendingAction = pendingActionFromUiAction(action, hermesContextSnapshot) || nextPendingAction;
        }
        continue;
      }
      const uiToolName = call.uiToolName || call.name.replace(/^mcp_olivia_/, "").replaceAll(".", "_");
      const uiActions = await resolveUiActions({
        toolCall: { id: call.id, name: uiToolName, arguments: "{}" },
        input: {},
        result: {
          tool: uiToolName,
          success: true,
          data: call.data && typeof call.data === "object"
            ? call.data as Record<string, unknown>
            : undefined,
          verification: call.verification as OliviaToolResult["verification"],
        },
        context: hermesContextSnapshot,
      });
      for (const action of uiActions) {
        send({ type: "ui_action", action });
        nextPendingAction = pendingActionFromUiAction(action, hermesContextSnapshot) || nextPendingAction;
      }
    }
    const hermesApprovalBlock = pendingActionBlock(nextPendingAction);
    const hermesToolEntries = hermesResult.toolCalls.map((call) => ({
      toolName: call.uiToolName || call.name.replace(/^mcp_olivia_/, "").replaceAll(".", "_"),
      result: {
        tool: call.name,
        success: call.success,
        data: call.data && typeof call.data === "object"
          ? call.data as Record<string, unknown>
          : undefined,
        error: call.error,
        code: call.code,
        verification: call.verification as OliviaToolResult["verification"],
      } satisfies OliviaToolResult,
    }));
    const nonReadOnlyEntries = hermesToolEntries.filter(
      ({ toolName }) => !isReadOnlyOliviaTool(toolName),
    );
    const localWork = nonReadOnlyEntries.flatMap(({ result }) => {
      const verified = verifiedWorkFromTool(result);
      return verified ? [verified] : [];
    });
    const storedWork = mutationRequested || nonReadOnlyEntries.length
      ? await readHermesVerifiedWork(db, requestId) : [];
    const verifiedWork = [...localWork, ...storedWork];
    const workSummary = summarizeVerifiedWork(verifiedWork);
    if (!workSummary && isToolExecutionMiss({ message, responseText: hermesResult.text, toolCallCount: hermesResult.toolCalls.length })) {
      console.warn("[CHAT ROUTE] HERMES_TOOL_MISS_RETRY", { requestId, requestClass });
      throw new BrainUnavailableError("이 요청의 저장 결과를 확인하지 못했어요.", true);
    }
    const resolvedText = resolveHermesFinalText({
      pendingActionPrompt: nextPendingAction?.prompt,
      nonReadOnlyEntries,
      verificationCalls: hermesResult.toolCalls,
      hermesRawText: hermesResult.text,
    });
    const lastResultByTool = new Map(nonReadOnlyEntries.map(({ toolName, result }) => [toolName, result]));
    const errors = [...lastResultByTool.values()]
      .filter((result) => !result.success && result.error && !verifiedWorkFromTool(result))
      .map((result) => result.error);
    const useStoredResult = Boolean(workSummary && !nextPendingAction);
    const hermesText = useStoredResult ? [workSummary, ...new Set(errors)].join("\n") : resolvedText.text;
    const finalTextSource = useStoredResult ? "verified_work" : resolvedText.source;
    const displayResolution = resolveHermesDisplayText({
      guardedResponse: guardedResponse || useStoredResult,
      anyLiveDeltaSent,
      liveStreamedText,
      hermesText,
      hermesRawText: hermesResult.text,
      scriptGuardPoisoned: scriptGuard.isPoisoned(),
      fallbackMessage: OLIVIA_FALLBACK_MESSAGES.sanitizationFallback,
    });
    if (displayResolution.additionalDeltaToSend) {
      console.error("[olivia-v2] abnormal script detected mid-stream (hermes), appending fallback", { requestId });
      send({ type: "text_delta", messageId, delta: displayResolution.additionalDeltaToSend });
    }
    const finalDisplayText = displayResolution.finalDisplayText;
    const alreadyFullyStreamed = displayResolution.alreadyFullyStreamed;
    console.info("[HermesTurn]", {
      requestId,
      intent: requestClass,
      agentEngine: "hermes",
      legacySelectedToolCount: selectedToolCount,
      mcpCatalogMode: "full",
      usage: hermesResult.usage ?? null,
      activeResource: hermesRuntime.context.activeResource,
      resolvedWorkSessionId: hermesRuntime.workSession?.id,
      memoryCount: taughtMemories.length,
      memoryIds: taughtMemories.map((memory) => memory.id),
      historyCount: hermesRuntime.history.length,
      toolCalls: hermesResult.toolCalls.map((call) => ({
        name: call.name,
        success: call.success,
        mode: call.mode,
      })),
      uiActionCount: hermesResult.toolCalls.reduce(
        (sum, call) => sum + (call.success ? (call.uiActions?.length ?? 0) : 0),
        0,
      ),
      finalTextSource,
      streamedLive: alreadyFullyStreamed,
    });
    onRouteState({ activeAgentEngine: "hermes", chatRouteLabel: "HERMES" });
    console.info("[CHAT ROUTE] HERMES", { requestId });
    if (!alreadyFullyStreamed) await flushTextAsDeltas(finalDisplayText, send, messageId);
    await saveTurnAssistant(finalDisplayText, {
      blocks: [
        { type: "text", text: finalDisplayText },
        ...(hermesApprovalBlock ? [hermesApprovalBlock] : []),
      ],
      agentEngine: "hermes",
      hermesRunId: hermesResult.runId,
      toolCalls: hermesResult.toolCalls.map(({
        id, name, success, mode, resourceType, resourceId, verification,
      }) => ({ id, name, success, mode, resourceType, resourceId, verification })),
      ...(verifiedWork.length ? { verifiedWork } : {}),
      ...resourceMetadata,
    });
    if (nextPendingAction) {
      await mergeAssistantConversationMetadata(db, {
        ownerId,
        conversationId,
        metadata: { pendingAction: nextPendingAction },
      });
    }
    return { handled: true };
  } catch (hermesError) {
    if (signal.aborted) throw hermesError;
    const fallbackReason = hermesError instanceof Error ? hermesError.message : "Hermes 응답을 받지 못했어요.";
    const verifiedWork = hermesResponseReceived ? [] : await readHermesVerifiedWork(db, requestId);
    const text = summarizeVerifiedWork(verifiedWork);
    if (text) {
      onRouteState({ activeAgentEngine: "legacy", chatRouteLabel: "FALLBACK", fallbackReason });
      console.info("[CHAT ROUTE] VERIFIED_WORK_RECOVERY", { requestId });
      await flushTextAsDeltas(text, send, messageId);
      await saveTurnAssistant(text, {
        blocks: [{ type: "text", text }],
        routeDecision: "VERIFIED_WORK_RECOVERY",
        verifiedWork,
      });
      return { handled: true };
    }
    if (
      hermesStartedOutput
      || anyLiveDeltaSent
      || !isBrainFallbackSafe(hermesError)
    ) {
      throw hermesError;
    }
    onRouteState({
      activeAgentEngine: "legacy",
      chatRouteLabel: "FALLBACK",
      fallbackReason,
    });
    console.warn("[CHAT ROUTE] FALLBACK", {
      requestId,
      requestedEngine: "hermes",
      actualEngine: "rules",
      fallbackReason,
    });
    return { handled: false, fallbackReason };
  }
}
