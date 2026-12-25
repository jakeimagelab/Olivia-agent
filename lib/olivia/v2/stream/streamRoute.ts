import { bridgePhotoFlowKey, handleBridgePhotoTurn } from "./bridgePhotoTurn";
import { interpretBridgePhotoTurn } from "./bridgePhotoInterpretation";
import { isBridgePhotoReply, isBridgePhotoButtonReply, readBridgePhotoFlow } from "@/lib/olivia/v2/toolExecutors/bridgePhotoFlow";
import { recentBridgePhotoFolders } from "@/lib/olivia/v2/toolExecutors/bridgePhotoFolders";
import {
  getWholeBridgeFolderConfirmation, planBridgePhotoOperation, resolveBridgePhotoTarget,
} from "@/lib/olivia/v2/toolExecutors/bridgePhotoOperations";
import { NextRequest } from "next/server";
import { ensurePrimaryAssistantOwner } from "@/lib/assistant/owners/service";
import {
  getOrCreateAssistantConversation,
  listAssistantMessages,
  mergeAssistantConversationMetadata,
  saveAssistantMessage,
  updateAssistantApprovalBlockState,
} from "@/lib/assistant/conversations/service";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";
import { executeAgentTool } from "@/lib/olivia/v2/toolExecutor";
import { TRANSACTION_STATEMENT_TOOL } from "@/lib/olivia/v2/toolExecutors/transactionStatement";
import { statementChatRequest, statementChoiceFromHistory } from "@/lib/olivia/v2/transactionStatementIntent";
import { classifyOliviaRequest } from "@/lib/olivia/v2/modelRouter";
import { isDirectToolExecutionEnabled, resolveOliviaEngineRoute } from "@/lib/olivia/v2/engineRouting";
import type { OliviaStreamEvent } from "@/lib/olivia/v2/types";
import { buildOliviaRuntimeContext } from "@/lib/olivia/runtime/buildRuntimeContext";
import { resolveServerBaseUrl } from "@/lib/baseUrl";
import { resolveDeterministicResponse } from "@/lib/olivia/orchestrator/handleRequest";
import { classifyRequestKind } from "@/lib/olivia/orchestrator/classifyRequest";
import { applyAliasRewrite } from "@/lib/olivia/intelligence/aliasResolver";
import { applyReferentRewrite } from "@/lib/olivia/intelligence/referentResolver";
import { buildCanonicalRecentUserText, buildLastActionFollowupHint, getOliviaToolDomains, OLIVIA_TOOL_DOMAINS, resolveCompletedActionAcknowledgement, resolveRequiredFollowupTool, restoreDocumentContextFromHistory, selectOliviaTools } from "@/lib/olivia/v2/toolSelection";
import { listActiveMemories } from "@/lib/olivia/memory/repository";
import { inferPersistentRunClientName, inferPersistentRunType, shouldCreatePersistentAgentRun } from "@/lib/olivia/v2/persistentRunClassifier";
import { createAgentRun } from "@/lib/olivia/agentRuns/service";
import { hasDatabaseFastPath, resolveDatabaseFastPath } from "@/lib/olivia/v2/databaseFastPath";
import { OLIVIA_FALLBACK_MESSAGES } from "@/lib/olivia/output/errorMessages";
import { resolveDocumentBrand } from "@/lib/olivia/brandResolver";
import { currentHermesUsage, trackHermesUsage } from "@/lib/hermes/usage";
import { hermesRequestFailureNotice } from "@/lib/hermes/fallback";
import type { AssistantChannel } from "@/lib/assistant/types";
import { sanitizeOliviaAttachments } from "@/lib/olivia/chatAttachments";
import {
  pendingActionBlock,
  pendingActionFromUiAction,
  pendingActionPromptContext,
  readPendingAction,
  resolvePendingActionContext,
  resolvePendingActionTurn,
} from "@/lib/olivia/conversation/dialogueState";
import { isNasReconnectChatRequest, isSystemStatusChatRequest } from "@/lib/system-status/chatIntent";
import { collectSystemStatus } from "@/lib/system-status/service";
import { formatSystemStatusForChat } from "@/lib/system-status/format";
import { requestNasReconnectFromChat } from "@/lib/olivia/nasRecovery";
import {
  executePhotoDirectTurn,
  isPhotoDirectExecutionEnabled,
  parsePhotoDirectCommand,
  readPendingPhotoDirectExecution,
  shouldGuardPhotoDirectTurn,
} from "@/lib/photo-storage/directChatExecution";
import { isClientScopedExecutionRequest } from "@/lib/olivia/v2/executionIntent";
// PHASE 4 작업 5(2026-09-25) — route.ts를 400줄 안팎으로 줄이려고 순수 헬퍼를 lib/olivia/v2/stream/*로
// 옮겼다. 동작 변경 없음 — 그대로 옮기고 import만 바꿨다.
import {
  normalizeContext,
  optionalString,
} from "@/lib/olivia/v2/stream/contextPrompt";
import { flushTextAsDeltas } from "@/lib/olivia/v2/stream/scriptGuard";
import { toolStatus } from "@/lib/olivia/v2/stream/toolStatusLabels";
import { PHOTO_DIRECT_TURN_TIMEOUT_MS, executePhotoToolBeforeDeadline } from "@/lib/olivia/v2/stream/photoDirectTool";
import {
  clientTargetConflictQuestion,
  clientTargetQuestion,
  recentClientProjectContextFromHistory,
  resolveTrustedClientProjectContext,
  shouldRequireClientSelection,
} from "@/lib/core/context/clientTarget";
import { buildAssistantEngineMetadata } from "@/lib/olivia/v2/fallbackMetadata";
import { buildExecutedToolsContext, withExecutedToolsMetadata } from "@/lib/olivia/v2/executionEvidence";
import { summarizeVerifiedWork, trackedPhotoJobs, verifiedWorkFromMetadata, verifiedWorkFromTool, type VerifiedWork } from "@/lib/olivia/v2/verifiedWork";
import { handlePendingActionTurn } from "@/lib/olivia/v2/stream/pendingAction";
import { runHermesTurn, type ChatRouteLabel } from "@/lib/olivia/v2/stream/hermesTurn";
import { resourceMetadataFromTool } from "@/lib/olivia/v2/stream/resourceMetadata";
import { isDirectQuoteCandidate, isQuoteCreationTurn, resolveDirectQuoteRequest } from "@/lib/olivia/v2/stream/directQuoteRequest";
import { createRemoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
import { internalFetcher } from "@/lib/olivia/v2/toolExecutors/http";
import { resolveRemovedChatFeatureNotice } from "@/lib/olivia/removedChatFeature";
import { mentionsPhotoWork } from "@/lib/olivia/capabilities/photoTaskKeywords";
import { answersRecentQuestion, parseCalendarRequest } from "./calendarRegistration";

const photoDirectDataSource = createRemoteWorkerNasDataSource({ fetcher: internalFetcher });

function encodeEvent(event: OliviaStreamEvent) {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function isInternalServerRequest(req: NextRequest): boolean {
  const key = process.env.INTERNAL_API_KEY;
  if (!key) return false;
  return req.headers.get("x-internal-key") === key;
}

export async function handleOliviaStreamPost(req: NextRequest) {
  const requestStartedAt = performance.now();
  const requestId = crypto.randomUUID();
  // 관리자 브라우저 세션 또는 Telegram 등의 인증된 내부 호출만 허용한다.
  const internalRequest = isInternalServerRequest(req);
  const authenticated = isAdminSession(req) || internalRequest;
  const authMs=performance.now()-requestStartedAt;
  if (!authenticated) {
    return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  }

  const body = await req.json() as Record<string, unknown>;
  const rawMessage = String(body.message || "").trim();
  if (!rawMessage) return Response.json({ ok: false, error: "메시지를 입력해주세요." }, { status: 400 });
  const messageChannel: AssistantChannel = internalRequest && body.channel === "telegram" ? "telegram" : "web";
  const persistedUserMessageId = internalRequest ? optionalString(body.persistedUserMessageId) : undefined;
  const assistantExternalMessageId = internalRequest
    ? optionalString(body.assistantExternalMessageId)
    : optionalString(body.responseId);
  const inboundAttachments = sanitizeOliviaAttachments(body.attachments);

  const normalizedContext = normalizeContext(body.context);
  const resolvedBrand = resolveDocumentBrand({
    message: rawMessage,
    contextBrand: normalizedContext.brand,
    activeClientName: normalizedContext.activeClientName,
  });
  // 이번 요청에만 사용하는 유효 Context다. 전역 store나 전체 고객 객체를 복사하지 않으며,
  // 실제 문서/Workspace가 열리면 각 기능 store가 계속 Source of Truth가 된다.
  const context = resolvedBrand
    ? { ...normalizedContext, brand: resolvedBrand }
    : normalizedContext;
  const pageContext = optionalString(body.pageContext);
  const replyContext = body.replyContext && typeof body.replyContext === "object" && !Array.isArray(body.replyContext)
    ? body.replyContext as Record<string, unknown>
    : undefined;

  // Context Intelligence(코드 요청서 2026-08-17) — "히어" 같은 별칭이나 "그 병원"/"이거"/
  // "아까 거" 같은 지시어를, LLM을 부르기도 전에 결정론적으로(비용 없이) 실명으로 풀 수
  // 있으면 미리 풀어둔다. 이렇게 하면 이 아래의 orchestrator/GPT/도구 30여 개가 전부 코드
  // 수정 없이 그 혜택을 받는다(도구는 여전히 기존처럼 clientName 문자열을 받아 fuzzy 검색만
  // 한다 — 여기서 하는 일은 "히어"를 "히어산부인과"로 바꿔주는 것뿐). 애매하면(별칭/지시어
  // 자체가 없거나, 풀 수 있는 대상이 없으면) 원문을 그대로 두고 기존처럼 LLM이 처리한다.
  const aliasRewrite = applyAliasRewrite(context.aliases, rawMessage);
  const referentRewrite = applyReferentRewrite(aliasRewrite.text, context);
  const message = referentRewrite.text;
  // Hermes/MCP 자체가 끊긴 상황을 진단하는 요청은 모델이나 MCP에 맡기면 영원히 실행될 수 없다.
  // 그래서 이 의도만큼은 Olivia 서버가 직접 판정하고 아래 스트림 앞단에서 읽기 전용 점검한다.
  const nasReconnectChatRequest = isNasReconnectChatRequest(message);
  const systemStatusChatRequest = nasReconnectChatRequest || isSystemStatusChatRequest(message);
  const resolutionApplied = [...aliasRewrite.applied, ...referentRewrite.applied];
  if (resolutionApplied.length) {
    console.info("[OliviaContext] resolved", { rawMessage, message, resolutionApplied });
  }

  // 오늘 날짜와 확정된 화면 이동은 코드에서 직접 처리한다.
  const oliviaRuntime = buildOliviaRuntimeContext();
  const requestKind = classifyRequestKind(message);
  // 설정 카드는 폴더를 고를 수 있는 브라우저에서만 열린다. 옛 화면은 이 값을 보내지 않으므로 기존대로 연다.
  const deterministic = resolveDeterministicResponse(message, oliviaRuntime, context, {
    canOpenCards: messageChannel === "web" && body.canOpenCards !== false,
    linkBase: messageChannel === "web" ? "" : resolveServerBaseUrl(),
  });

  const requestClass = classifyOliviaRequest(message, context);
  // 화면 선택보다 원문에 적힌 고객명·항목이 우선이다. 여러 줄 견적 원문은 파서가
  // 이미 직접 읽을 수 있으므로, 고객 선택 가드가 이를 "대상 없음"으로 막으면 안 된다.
  const directQuoteCandidate = isDirectQuoteCandidate(rawMessage);
  const statementCommand = statementChatRequest(rawMessage);
  const quoteCreationTurn = isQuoteCreationTurn(rawMessage);
  let calendarRequest = !inboundAttachments.length && !directQuoteCandidate && !statementCommand && isDirectToolExecutionEnabled()
    ? parseCalendarRequest(rawMessage, oliviaRuntime.todayISO) : undefined;
  const persistentAgentRun = shouldCreatePersistentAgentRun(message, requestClass);
  const recentUserText = optionalString(body.recentUserText);
  let selectedTools = selectOliviaTools({ requestClass, message, context, recentText: recentUserText });
  if (quoteCreationTurn) selectedTools = selectedTools.filter((tool) => !tool.name.startsWith("update_quote_"));
  // Adaptive Memory용 scope만 여기서 미리 계산해둔다(순수 함수, DB 호출 없음) — 실제 조회는
  // 스트림 안에서 history 등 기존에 이미 병렬로 부르던 DB 호출들과 함께 묶는다. 예전엔 여기서
  // 바로 await listActiveMemories(...)를 했는데, deterministic/fast-path/persistentAgentRun처럼
  // LLM/도구가 아예 필요 없는 요청까지 스트림이 시작하기도 전에 Supabase 왕복 하나를 더 기다리게
  // 만들어서 "셀렉매칭" 같은 요청까지 체감상 느려졌다(2026-08-24 사용자 리포트) — 특히 마이그레이션
  // 미적용 상태(테이블 없음)에서는 매 요청마다 실패하는 조회를 순차로 기다린 셈이라 더 심했다.
  const memoryScopes = getOliviaToolDomains(message, context, recentUserText);
  const databaseFastPath = hasDatabaseFastPath(message, messageChannel === "web");
  const removedFeatureNotice = resolveRemovedChatFeatureNotice(rawMessage);
  const engineRoute = resolveOliviaEngineRoute({ deterministicAction: Boolean(deterministic || calendarRequest), databaseFastPath });

  console.info("[OliviaRouter]", {
    requestKind,
    routeDecision: calendarRequest ? "CALENDAR_DIRECT" : deterministic?.routeDecision ?? "HERMES",
    requestClass,
    clientId: context.activeClientId,
    projectId: context.activeProjectId,
    workspace: context.activeWorkspace,
    resourceId: context.activeResourceId,
    requestId,
    selectedToolCount: selectedTools.length,
    persistentAgentRun,
    requestedAgentEngine: engineRoute.requestedEngine,
    agentEngine: engineRoute.actualEngine,
    directToolExecutionEnabled: engineRoute.directToolExecutionEnabled,
    engineRouteReason: engineRoute.reason,
  });

  const encoder = new TextEncoder();
  const responseStream = new ReadableStream<Uint8Array>({
    start: (controller) => trackHermesUsage(async () => {
      let activeAgentEngine: "hermes" | "legacy" = engineRoute.actualEngine;
      // 직접 처리, Hermes 응답, 연결 장애를 진단용 메타데이터로 기록한다.
      let chatRouteLabel: ChatRouteLabel | undefined;
      // 기존 메시지 메타데이터의 legacy 값은 코드에서 직접 처리한 경우에도 사용한다.
      let fallbackReason: string | undefined;
      let closed = false;
      let firstEventMs: number | undefined;
      let modelFirstTokenMs: number | undefined;
      let historyMs = 0;
      let contextMs = 0;
      let toolExecutionMs = 0;
      let toolRounds = 0;
      const send = (event: OliviaStreamEvent) => {
        if (!closed) {
          if (firstEventMs === undefined) firstEventMs = performance.now() - requestStartedAt;
          controller.enqueue(encoder.encode(encodeEvent(event)));
        }
      };
      const messageId = optionalString(body.responseId) || crypto.randomUUID();

      // 연결이 성립하면 DB 준비보다 먼저 UI가 즉시 응답 상태를 표시한다.
      send({ type: "message_start", messageId });
      send({ type: "agent_status", status: "요청을 확인했어요." });

      try {
        if (systemStatusChatRequest) {
          send({ type: "agent_status", status: nasReconnectChatRequest ? "맥스튜디오에 NAS 연결을 맡기는 중…" : "Olivia 시스템 연결을 직접 점검하는 중…" });
          const report = nasReconnectChatRequest ? null : await collectSystemStatus();
          const text = report ? formatSystemStatusForChat(report) : await requestNasReconnectFromChat(getSupabaseAdmin());
          send({ type: "text_delta", messageId, delta: text });

          // Supabase 자체 장애도 진단할 수 있어야 하므로 진단 응답은 DB 저장보다 먼저 보낸다.
          // 대화 저장은 best-effort이며, 실패해도 이미 만들어진 진단 응답을 에러로 바꾸지 않는다.
          let conversationId: string | undefined;
          let persistedMessageId: string | undefined;
          try {
            const db = getSupabaseAdmin();
            const owner = await ensurePrimaryAssistantOwner(db);
            const requestedConversationId = optionalString(body.conversationId);
            const [defaultConversation, requestedResult] = await Promise.all([
              getOrCreateAssistantConversation(db, owner.id),
              requestedConversationId
                ? db.from("assistant_conversations").select("id,owner_id").eq("id", requestedConversationId).eq("owner_id", owner.id).maybeSingle()
                : Promise.resolve({ data: null, error: null }),
            ]);
            const conversation = requestedResult.data
              ? requestedResult.data as { id: string; owner_id: string }
              : defaultConversation;
            conversationId = conversation.id;
            const userMessage = persistedUserMessageId
              ? await db.from("olivia_chat_messages").select("id").eq("id", persistedUserMessageId).eq("owner_id", owner.id).eq("conversation_id", conversation.id).eq("role", "user").single()
              : await saveAssistantMessage(db, {
                ownerId: owner.id,
                conversationId: conversation.id,
                role: "user",
                content: rawMessage,
                channel: messageChannel,
                externalMessageId: optionalString(body.clientRequestId) || crypto.randomUUID(),
                metadata: { context, pageContext, routeDecision: "SYSTEM_STATUS_DIRECT" },
              });
            const userMessageId = "message" in userMessage
              ? String(userMessage.message.id)
              : String(userMessage.data?.id ?? "");
            const saved = await saveAssistantMessage(db, {
              ownerId: owner.id,
              conversationId: conversation.id,
              role: "assistant",
              content: text,
              channel: messageChannel,
              externalMessageId: assistantExternalMessageId,
              parentMessageId: userMessageId || undefined,
              deliveryStatus: messageChannel === "telegram" ? "queued" : undefined,
              metadata: {
                blocks: [{ type: "text", text }],
                routeDecision: "SYSTEM_STATUS_DIRECT",
                ...(report ? { systemStatusIssueCount: report.issueCount } : {}),
                executedTools: [],
              },
            });
            persistedMessageId = String(saved.message.id);
          } catch (persistError) {
            console.warn("[system-status] 채팅 기록 저장 실패", persistError instanceof Error ? persistError.message : persistError);
          }

          send({
            type: "message_complete",
            messageId,
            conversationId,
            persistedMessageId,
            resolvedContext: {
              clientId: context.activeClientId,
              clientName: context.activeClientName,
              projectId: context.activeProjectId,
              projectName: context.activeProjectName,
            },
          });
          return;
        }

        const db = getSupabaseAdmin();
        const contextStartedAt = performance.now();
        const owner = await ensurePrimaryAssistantOwner(db);
        const requestedConversationId = optionalString(body.conversationId);
        const [defaultConversation, requestedResult] = await Promise.all([
          getOrCreateAssistantConversation(db, owner.id),
          requestedConversationId
            ? db.from("assistant_conversations").select("id,owner_id").eq("id", requestedConversationId).eq("owner_id", owner.id).maybeSingle()
            : Promise.resolve({ data: null, error: null }),
        ]);
        const conversation = requestedResult.data
          ? requestedResult.data as { id: string; owner_id: string }
          : defaultConversation;
        contextMs = performance.now() - contextStartedAt;

        const historyStartedAt = performance.now();
        // taughtMemories는 deterministic/fast-path/persistentAgentRun이면 아예 안 쓰지만, 그 판단
        // 자체가 이 아래에서 일어나고 history/saveAssistantMessage도 그 판단과 무관하게 항상 먼저
        // 불러오던 기존 구조라, 같은 Promise.all에 얹어도 그 경로들의 지연 시간이 늘지 않는다(이미
        // 지불하던 병렬 호출 묶음에 하나 더 낀 것뿐 — 순차 대기가 아니다).
        const userMessagePromise = persistedUserMessageId
          ? db.from("olivia_chat_messages")
            .select("id")
            .eq("id", persistedUserMessageId)
            .eq("owner_id", owner.id)
            .eq("conversation_id", conversation.id)
            .eq("role", "user")
            .single()
            .then(({ data, error }) => {
              if (error || !data) throw new Error("저장된 Telegram 메시지를 찾지 못했어요.");
              return { message: data, duplicate: true };
            })
          : saveAssistantMessage(db, {
            ownerId: owner.id,
            conversationId: conversation.id,
            role: "user",
            // 사용자가 실제로 타이핑한 원문을 저장한다(화면에도 이게 그대로 보임) — 별칭/지시어를
            // 실명으로 치환한 message는 이 요청의 LLM 처리에만 쓰고 기록에는 안 남긴다.
            content: rawMessage,
            channel: messageChannel,
            externalMessageId: optionalString(body.clientRequestId) || crypto.randomUUID(),
            metadata: {
              context,
              pageContext,
              requestClass,
              requestKind,
              routeDecision: calendarRequest ? "CALENDAR_DIRECT" : deterministic?.routeDecision ?? "GPT_FALLBACK",
              requestId,
              resolvedMessage: message !== rawMessage ? message : undefined,
              ...(replyContext ? { replyContext } : {}),
              ...(inboundAttachments.length ? { attachments: inboundAttachments } : {}),
            },
          });
        const [historyRows, userMessageResult, conversationMetadataResult, taughtMemories] = await Promise.all([
          calendarRequest?.explicit ? [] : listAssistantMessages(db, owner.id, conversation.id, 30),
          userMessagePromise,
          calendarRequest?.explicit ? { data: null } : db.from("assistant_conversations").select("metadata").eq("id",conversation.id).maybeSingle(),
          calendarRequest?.explicit ? [] : listActiveMemories(db, { turn: { domains: memoryScopes, knownDomains: OLIVIA_TOOL_DOMAINS } }),
        ]);
        // Telegram inbound는 v2 호출 전에, Web inbound도 이 병렬 구간에서 canonical store에
        // 저장된다. 현재 메시지가 history 조회에 잡히더라도 message 인자와 중복되지 않게 제외한다.
        const userMessageId = String(userMessageResult.message.id);
        const history = historyRows.filter((row) => row.id !== userMessageId);
        const directQuoteRequest = resolveDirectQuoteRequest(rawMessage, history);
        // 현재 요청 원문은 Quote Engine의 결정론적 mode guard에 전달한다. 모델이 packageId를
        // 잘못 채워도 원문에 "패키지"가 없으면 CUSTOM으로 강제하기 위한 실행 전용 값이다.
        let effectiveContext = restoreDocumentContextFromHistory({
          ...context,
          currentRequestText: rawMessage,
          // 클라이언트가 보내는 context 값이 아니라 인증된 canonical conversation id만 쓴다.
          // create_quote 같은 mutation의 짧은 재전송 멱등성에 사용한다.
          currentConversationId: conversation.id,
        }, history);
        const conversationMetadata = conversationMetadataResult.data?.metadata && typeof conversationMetadataResult.data.metadata === "object"
          ? conversationMetadataResult.data.metadata as Record<string, unknown>
          : {};
        const photoDirectExecutionEnabled = isPhotoDirectExecutionEnabled();
        const pendingPhotoDirectExecution = readPendingPhotoDirectExecution(conversationMetadata);
        let photoDirectTurn = false;
        let pendingAction = readPendingAction(conversationMetadata);
        if (calendarRequest && !calendarRequest.explicit && (pendingAction?.status === "pending" || answersRecentQuestion(history.at(-1)))) calendarRequest = undefined;
        const pendingTurn = resolvePendingActionTurn(rawMessage, pendingAction);
        const pendingPromptHint = pendingTurn === "correction" && pendingAction
          ? `[사용자가 수정한 직전 승인안]\n${pendingAction.prompt}\n기존 입력은 실행하지 말고 이번 메시지의 새 조건으로 다시 계산하거나 확인한다.`
          : pendingActionPromptContext(pendingAction);
        // §7/§8 "왜 안 바뀌는 거야?" 같은 후속 항의를 새 Intent로 재분류하지 않는다 — 직전
        // turn에 실제로 어떤 Tool이 실행됐는지(성공/실패)를 짧게 복기시킨다.
        const executedToolsHint = buildExecutedToolsContext(history);
        const lastActionHint = buildLastActionFollowupHint(rawMessage, history);
        const historyHint = [pendingPromptHint, executedToolsHint, lastActionHint].filter(Boolean).join("\n\n") || undefined;
        if (pendingAction) effectiveContext = resolvePendingActionContext(effectiveContext, pendingAction);
        const canonicalRecentUserText = buildCanonicalRecentUserText(history);
        const effectiveRecentUserText = [canonicalRecentUserText, recentUserText].filter(Boolean).join("\n");
        selectedTools = selectOliviaTools({ requestClass, message, context: effectiveContext, recentText: effectiveRecentUserText });
        if (quoteCreationTurn) selectedTools = selectedTools.filter((tool) => !tool.name.startsWith("update_quote_"));
        const requiredFollowupTool = requestClass === "TOOL_ACTION"
            ? resolveRequiredFollowupTool({ message, recentText: effectiveRecentUserText, availableToolNames: selectedTools.map((tool) => tool.name) })
            : undefined;
        if (requiredFollowupTool || canonicalRecentUserText) {
          console.info("[OliviaContext] canonical history restored", {
            requestId,
            requiredFollowupTool,
            selectedToolCount: selectedTools.length,
          });
        }
        // [임시 진단] production에서는 절대 노출하지 않는다 — VERCEL_ENV가 있으면(Vercel 배포)
        // 그 값을 기준으로, 없으면(순수 로컬) NODE_ENV를 기준으로 판단한다.
        const isDevDiagnostics = process.env.VERCEL_ENV
          ? process.env.VERCEL_ENV !== "production"
          : process.env.NODE_ENV !== "production";
        let resolvedContextForMessage = {
          clientId: effectiveContext.activeClientId,
          clientName: effectiveContext.activeClientName,
          clientSelectedAt: effectiveContext.activeClientSelectedAt,
          clientSource: effectiveContext.activeClientSource,
          projectId: effectiveContext.activeProjectId,
          projectName: effectiveContext.activeProjectName,
        };
        // PHASE 4 작업 1(2026-09-25) — 폴백이 일어난 턴은 한 곳(여기)에서만 기록하면 이후 모든
        // saveTurnAssistant 호출(hermes 성공/legacy/deterministic/fast-path 등 어디로 가든)이
        // 자동으로 agentEngine/fallbackReason을 DB metadata와 SSE 이벤트 둘 다에 싣는다.
        // 호출부의 오래된 "cloud" 같은 표기가 실제 route 판정을 덮어쓰지 못하게 여기서 강제한다.
        const saveTurnAssistant = async (content: string, metadata: Record<string, unknown>) => {
          const verifiedWork = verifiedWorkFromMetadata(metadata.verifiedWork);
          const verifiedWorkSummary = summarizeVerifiedWork(verifiedWork);
          if (verifiedWork.some((work) => work.kind === "calendar")) send({ type: "calendar_updated" });
          const startedPhotoJobs = trackedPhotoJobs(verifiedWork);
          const enrichedMetadata = withExecutedToolsMetadata(
            buildAssistantEngineMetadata({ ...metadata, requestId, hermesUsage: currentHermesUsage(), ...(startedPhotoJobs.length ? { trackedPhotoJobs: startedPhotoJobs } : {}) }, {
              agentEngine: activeAgentEngine,
              fallbackReason,
            }),
          );
          const saved = await saveAssistantMessage(db, {
            ownerId: owner.id,
            conversationId: conversation.id,
            role: "assistant",
            content,
            channel: messageChannel,
            externalMessageId: assistantExternalMessageId,
            parentMessageId: userMessageId,
            deliveryStatus: messageChannel === "telegram" ? "queued" : undefined,
            metadata: enrichedMetadata,
          });
          send({
            type: "message_complete",
            messageId,
            conversationId: conversation.id,
            persistedMessageId: String(saved.message.id),
            resolvedContext: resolvedContextForMessage,
            agentEngine: activeAgentEngine,
            ...(verifiedWorkSummary ? { verifiedWorkSummary, finalText: content } : {}),
            ...(fallbackReason ? { fallbackReason } : {}),
            ...(isDevDiagnostics && chatRouteLabel ? { chatRoute: chatRouteLabel } : {}),
          });
          return saved.message;
        };

        if (calendarRequest?.kind === "ask") {
          chatRouteLabel = "DIRECT_TOOL";
          const block = { type: "calendar_time_choices" as const, choices: calendarRequest.choices };
          send({ type: "text_delta", messageId, delta: calendarRequest.question });
          send({ type: "choice_block", messageId, block });
          await saveTurnAssistant(calendarRequest.question, {
            blocks: [{ type: "text", text: calendarRequest.question }, block], routeDecision: "CALENDAR_DIRECT",
          });
          return;
        }
        if (calendarRequest) {
          const { appointments } = calendarRequest;
          chatRouteLabel = "DIRECT_TOOL";
          if (userMessageResult.duplicate && !persistedUserMessageId) {
            send({ type: "calendar_updated" });
            send({ type: "text_delta", messageId, delta: "이미 접수된 일정 요청이에요. 달력에서 확인해 주세요." });
            send({ type: "message_complete", messageId, conversationId: conversation.id });
            return;
          }
          if (req.signal.aborted) return;
          const name = appointments.length > 1 ? "calendar_add_bulk" : "calendar_add";
          const input = name === "calendar_add_bulk" ? { tasks: appointments } : appointments[0];
          const id = crypto.randomUUID();
          const started = performance.now();
          toolRounds += 1;
          send({ type: "agent_status", status: "일정을 저장하는 중…" });
          send({ type: "tool_start", tool: name, toolCallId: id });
          const { result } = await executeAgentTool({ id, name, arguments: JSON.stringify(input) }, effectiveContext);
          toolExecutionMs += performance.now() - started;
          const work = verifiedWorkFromTool(result);
          const verifiedWork = work ? [work] : [];
          const text = summarizeVerifiedWork(verifiedWork) || result.error || "일정 저장 여부를 확인하지 못했어요. 달력에서 확인해 주세요.";
          send({ type: "tool_result", tool: name, toolCallId: id, success: result.success });
          send({ type: "text_delta", messageId, delta: text });
          await saveTurnAssistant(text, {
            blocks: [{ type: "text", text }],
            routeDecision: "CALENDAR_DIRECT",
            toolCalls: [{ id, name, success: result.success, verification: result.verification }],
            verifiedWork,
          });
          return;
        }

        const previousPhoto = readBridgePhotoFlow(conversationMetadata[bridgePhotoFlowKey]);
        // 사진 이야기이거나, 화면에 사진 작업이 열려 있거나, 사진 작업이 답을 기다릴 때만 헤르메스에 묻는다.
        const mayBePhotoTurn = mentionsPhotoWork(rawMessage) || isBridgePhotoButtonReply(rawMessage)
          || Boolean(effectiveContext.bridgeSelection || effectiveContext.photoTool
            || previousPhoto?.waiting || previousPhoto?.prompt || pendingPhotoDirectExecution);
        if (!directQuoteCandidate && !statementCommand && mayBePhotoTurn) {
          const photoReply = isBridgePhotoButtonReply(rawMessage) || previousPhoto?.prompt && isBridgePhotoReply(rawMessage);
          if (photoReply && await handleBridgePhotoTurn({
            db, ownerId: owner.id, conversationId: conversation.id, metadata: conversationMetadata,
            context: effectiveContext, reply: rawMessage, messageId, send, save: saveTurnAssistant,
            stopWithoutNas: body.mobile === true,
          })) return;

          const recentFolders = await recentBridgePhotoFolders(db, req.signal).catch((error: unknown) => {
            console.warn("[bridge-photo] recent folders unavailable", error instanceof Error ? error.message : "read failed");
            return [];
          });
          const interpreted = await interpretBridgePhotoTurn({
            message: rawMessage, context: effectiveContext, signal: req.signal,
            recent: { recentFolders, recentTask: previousPhoto?.waiting },
          });
          const { request, fallbackNotice, ...interpretation } = interpreted;
          console.info("[bridge-photo] interpretation", { requestId, ...interpretation, task: request?.tasks[0]?.task, kind: request?.kind });
          const usedRules = interpretation.engine === "rules";
          // The emergency word rules must not hijack an open document's rename.
          const offlineDocumentRename = usedRules && Boolean(effectiveContext.currentDocumentId)
            && request?.tasks.every(({ task, folder }) => task === "rename" && !folder) && !/사진|파일|브릿지|bridge/iu.test(rawMessage);
          if (request && !offlineDocumentRename) {
            activeAgentEngine = usedRules ? "legacy" : "hermes";
            if (await handleBridgePhotoTurn({
              db, ownerId: owner.id, conversationId: conversation.id, metadata: conversationMetadata,
              context: effectiveContext, request, reply: rawMessage, messageId, send,
              save: (content, metadata) => saveTurnAssistant(content, { ...metadata, photoInterpretation: interpretation }),
              fallbackNotice, stopWithoutNas: body.mobile === true,
            })) return;
          }
          if (usedRules) {
            photoDirectTurn = shouldGuardPhotoDirectTurn({
              enabled: photoDirectExecutionEnabled, userMessage: rawMessage, pendingState: pendingPhotoDirectExecution,
            });
          }
        }

        const statementRequest = statementCommand ? rawMessage : statementChoiceFromHistory(rawMessage, history);
        if (statementRequest) {
          activeAgentEngine = "legacy";
          chatRouteLabel = "DIRECT_TOOL";
          const toolCall = { id: crypto.randomUUID(), name: TRANSACTION_STATEMENT_TOOL, arguments: "{}" };
          send({ type: "agent_status", status: "저장된 견적서를 확인하는 중…" });
          send({ type: "tool_start", tool: toolCall.name, toolCallId: toolCall.id });
          const started = performance.now();
          const { result } = await executeAgentTool(toolCall, { ...effectiveContext, currentRequestText: statementRequest });
          toolExecutionMs += performance.now() - started;
          toolRounds += 1;
          const text = String((result.success ? result.data?.summary : result.error) || "거래명세서를 처리하지 못했습니다.");
          send({ type: "tool_result", tool: toolCall.name, toolCallId: toolCall.id, success: result.success, result: { message: text, ...result.data } });
          await flushTextAsDeltas(text, send, messageId);
          await saveTurnAssistant(text, {
            blocks: [{ type: "text", text }],
            routeDecision: "DIRECT_TRANSACTION_STATEMENT",
            statementChoice: result.data?.statementChoice ?? null,
            toolCalls: [{ id: toolCall.id, name: toolCall.name, success: result.success, verification: result.verification }],
          });
          return;
        }

        if (removedFeatureNotice) {
          activeAgentEngine = "legacy";
          chatRouteLabel = "DIRECT_TOOL";
          await flushTextAsDeltas(removedFeatureNotice, send, messageId);
          await saveTurnAssistant(removedFeatureNotice, {
            blocks: [{ type: "text", text: removedFeatureNotice }],
            routeDecision: "REMOVED_CHAT_FEATURE",
          });
          return;
        }

        // 견적 확인 카드가 떠 있는 동안의 모든 비승인/비취소 문장은 기존 원문을 수정하는
        // 요청이다. 모델 라우터나 다른 도구로 넘기지 않고 견적 판독기만 다시 실행한다.
        if (pendingAction?.toolName === "apply_quote_create" && pendingAction.status === "pending") {
          if (pendingTurn === "approve" || pendingTurn === "reject" || pendingTurn === "defer") {
            const pendingResult = await handlePendingActionTurn({
              db, ownerId: owner.id, conversationId: conversation.id, pendingAction, pendingTurn,
              effectiveContext, messageId, send, saveTurnAssistant,
            });
            if (pendingResult.handled) return;
          } else if (pendingTurn === "question") {
            const text = "위 견적서를 이 내용으로 만들지 확인하는 카드예요. 맞으면 [만들기], 고칠 게 있으면 바로 말해주세요.";
            await flushTextAsDeltas(text, send, messageId);
            await saveTurnAssistant(text, {
              blocks: [{ type: "text", text }],
              routeDecision: "QUOTE_APPROVAL_QUESTION",
            });
            return;
          } else {
            activeAgentEngine = "legacy";
            chatRouteLabel = "DIRECT_TOOL";
            const original = typeof pendingAction.toolInput.requestText === "string" ? pendingAction.toolInput.requestText : "";
            const revisedRequest = `${original}\n\n[수정 요청]\n${rawMessage}`.trim();
            const toolCall = { id: crypto.randomUUID(), name: "create_quote", arguments: JSON.stringify({ brand: pendingAction.toolInput.brand ?? null }) };
            const quoteContext = { ...effectiveContext, currentRequestText: revisedRequest };
            send({ type: "agent_status", status: toolStatus(toolCall.name) });
            send({ type: "tool_start", tool: toolCall.name, toolCallId: toolCall.id });
            const execution = await executeAgentTool(toolCall, quoteContext);
            for (const action of execution.uiActions) send({ type: "ui_action", action });
            const nextPending = execution.uiActions.reduce(
              (current, action) => pendingActionFromUiAction(action, quoteContext) || current,
              undefined as ReturnType<typeof pendingActionFromUiAction>,
            );
            send({
              type: "tool_result", tool: toolCall.name, toolCallId: toolCall.id,
              success: execution.result.success,
              result: execution.result.success ? execution.result.data || {} : { message: execution.result.error || "견적 요청을 다시 읽지 못했어요." },
            });
            if (execution.result.data?.readerEngine === "hermes") activeAgentEngine = "hermes";
            const text = execution.result.success
              ? String(execution.result.data?.summary || "수정한 내용으로 다시 읽었어요.")
              : String(execution.result.error || "견적 요청을 다시 읽지 못했어요.");
            if (nextPending) {
              await updateAssistantApprovalBlockState(db, {
                ownerId: owner.id, conversationId: conversation.id, approvalId: pendingAction.id, state: "replaced",
              });
              await mergeAssistantConversationMetadata(db, {
                ownerId: owner.id, conversationId: conversation.id, metadata: { pendingAction: nextPending },
              });
            }
            const block = pendingActionBlock(nextPending);
            if (!block) await flushTextAsDeltas(text, send, messageId);
            await saveTurnAssistant(text, {
              blocks: block ? [block] : [{ type: "text", text }],
              routeDecision: "DIRECT_QUOTE_REVISION",
              ...(execution.result.data?.readerEngine ? { quoteReaderEngine: execution.result.data.readerEngine } : {}),
              toolCalls: [{ id: toolCall.id, name: toolCall.name, success: execution.result.success, verification: execution.result.verification }],
            });
            return;
          }
        }
        // 직전 assistant turn이 DB 저장까지 검증한 작업을 가진 경우, "응/엉/그래"는 새
        // 요청이 아니다. Hermes/OpenAI에 다시 보내면 같은 일정을 중복 저장하거나, 모델의
        // 불필요한 연결 실패 문장이 실제 완료 결과를 덮을 수 있다.
        const completedActionAcknowledgement = resolveCompletedActionAcknowledgement(rawMessage, history);
        if (completedActionAcknowledgement) {
          activeAgentEngine = "legacy";
          chatRouteLabel = "DIRECT_TOOL";
          send({ type: "text_delta", messageId, delta: completedActionAcknowledgement });
          await saveTurnAssistant(completedActionAcknowledgement, {
            blocks: [{ type: "text", text: completedActionAcknowledgement }],
            routeDecision: "COMPLETED_ACTION_ACKNOWLEDGEMENT",
          });
          return;
        }
        if (directQuoteRequest.kind === "retry_missing") {
          activeAgentEngine = "legacy";
          chatRouteLabel = "DIRECT_TOOL";
          const text = "다시 만들 견적 요청을 찾지 못했어요. 요청 내용을 다시 보내주세요.";
          await flushTextAsDeltas(text, send, messageId);
          await saveTurnAssistant(text, {
            blocks: [{ type: "text", text }],
            routeDecision: "QUOTE_RETRY_SOURCE_MISSING",
          });
          return;
        }
        if (directQuoteRequest.kind === "create") {
          activeAgentEngine = "legacy";
          chatRouteLabel = "DIRECT_TOOL";
          const toolCall = {
            id: crypto.randomUUID(),
            name: "create_quote",
            arguments: JSON.stringify({ brand: null }),
          };
          const quoteContext = { ...effectiveContext, currentRequestText: directQuoteRequest.requestText };
          send({ type: "agent_status", status: toolStatus(toolCall.name) });
          send({ type: "tool_start", tool: toolCall.name, toolCallId: toolCall.id });
          const toolStartedAt = performance.now();
          const execution = await executeAgentTool(toolCall, quoteContext);
          const result = execution.result;
          toolExecutionMs += performance.now() - toolStartedAt;
          toolRounds += 1;
          const uiActions = execution.uiActions;
          for (const action of uiActions) send({ type: "ui_action", action });
          const nextPending = uiActions.reduce(
            (current, action) => pendingActionFromUiAction(action, quoteContext) || current,
            undefined as ReturnType<typeof pendingActionFromUiAction>,
          );
          if (nextPending) {
            await mergeAssistantConversationMetadata(db, {
              ownerId: owner.id, conversationId: conversation.id, metadata: { pendingAction: nextPending },
            });
          }
          send({
            type: "tool_result",
            tool: toolCall.name,
            toolCallId: toolCall.id,
            success: result.success,
            result: result.success ? result.data || {} : { message: result.error || "견적서 생성에 실패했어요." },
          });
          if (result.data?.readerEngine === "hermes") activeAgentEngine = "hermes";
          const text = result.success
            ? String(result.data?.summary || "견적서 초안을 확인해 주세요.")
            : String(result.error || "견적서 생성에 실패했어요.");
          const approvalBlock = pendingActionBlock(nextPending);
          if (!approvalBlock) await flushTextAsDeltas(text, send, messageId);
          await saveTurnAssistant(text, {
            blocks: approvalBlock ? [approvalBlock] : [{ type: "text", text }],
            routeDecision: directQuoteRequest.retry ? "DIRECT_QUOTE_RETRY" : "DIRECT_QUOTE_CREATE",
            ...(result.data?.readerEngine ? { quoteReaderEngine: result.data.readerEngine } : {}),
            toolCalls: [{ id: toolCall.id, name: toolCall.name, success: result.success, verification: result.verification }],
            ...(result.success ? resourceMetadataFromTool(toolCall.name, result.data) : {}),
          });
          return;
        }
        historyMs = performance.now() - historyStartedAt;

        send({ type: "message_start", messageId, conversationId: conversation.id });

        const replyClientId = optionalString(replyContext?.clientId);
        const replyClientName = optionalString(replyContext?.clientName);
        const replyProjectId = optionalString(replyContext?.projectId);
        const replyProjectName = optionalString(replyContext?.projectName);
        const recentClientProject = recentClientProjectContextFromHistory(history);
        const trustedClientProject = resolveTrustedClientProjectContext({
          message,
          snapshot: context,
          explicit: {
            clientId: replyClientId,
            clientName: replyClientName,
            projectId: replyProjectId,
            projectName: replyProjectName,
          },
          recent: recentClientProject,
        });
        // 순수 화면 이동(예: "메모 열어줘")은 고객 대상이 없는 명령이다. 화면과 최근
        // 대화의 고객이 달라도 대상 선택 질문으로 막지 않고 아래 결정론적 navigation으로 보낸다.
        if (trustedClientProject.clientConflict && isClientScopedExecutionRequest(message)) {
          const text = clientTargetConflictQuestion({
            message,
            conflict: trustedClientProject.clientConflict,
          });
          send({ type: "text_delta", messageId, delta: text });
          await saveTurnAssistant(text, {
            blocks: [{ type: "text", text }],
            routeDecision: "CLIENT_CONTEXT_AMBIGUOUS",
          });
          return;
        }
        if (!directQuoteCandidate && shouldRequireClientSelection({ message, resolved: trustedClientProject })) {
          const text = clientTargetQuestion(context, "작업");
          send({ type: "text_delta", messageId, delta: text });
          await saveTurnAssistant(text, {
            blocks: [{ type: "text", text }],
            routeDecision: "CLIENT_CONTEXT_REQUIRED",
          });
          return;
        }
        // 대화에서 가장 최근에 실제로 확정한 고객 또는 이번 reply context가 선택되면, 단순
        // "견적서 열어줘"에도 그 대상을 tool context로 넘긴다. 화면 선택만 있는 구버전 경로는
        // 기존처럼 화면을 유지한다.
        if (
          isClientScopedExecutionRequest(message)
          || trustedClientProject.clientSource === "conversation"
          || trustedClientProject.clientSource === "explicit"
        ) {
          effectiveContext = {
            ...effectiveContext,
            activeClientId: trustedClientProject.clientId,
            activeClientName: trustedClientProject.clientName,
            activeClientSelectedAt: trustedClientProject.clientSelectedAt,
            activeClientSource: trustedClientProject.clientSource,
            activeProjectId: trustedClientProject.projectId,
            activeProjectName: trustedClientProject.projectName,
          };
          resolvedContextForMessage = {
            clientId: effectiveContext.activeClientId,
            clientName: effectiveContext.activeClientName,
            clientSelectedAt: effectiveContext.activeClientSelectedAt,
            clientSource: effectiveContext.activeClientSource,
            projectId: effectiveContext.activeProjectId,
            projectName: effectiveContext.activeProjectName,
          };
        }

        // 승인을 기다리는 짧은 답은 저장된 tool/input으로 결정론적으로 처리한다.
        const pendingResult = await handlePendingActionTurn({
          db,
          ownerId: owner.id,
          conversationId: conversation.id,
          pendingAction,
          pendingTurn,
          effectiveContext,
          messageId,
          send,
          saveTurnAssistant,
        });
        pendingAction = pendingResult.pendingAction;
        if (pendingResult.handled) return;

        const wholeBridgeFolder = getWholeBridgeFolderConfirmation(conversationMetadata.pendingBridgePhotoOperation, rawMessage);
        const bridgeIntent = wholeBridgeFolder?.intent;
        if (messageChannel === "web" && bridgeIntent) {
          const bridgeScope = effectiveContext.bridgeSelection;
          // An unqualified rename must not intercept an active document rename.
          const documentRename = bridgeIntent === "rename" && Boolean(effectiveContext.currentDocumentId)
            && !/사진|파일/u.test(rawMessage) && !wholeBridgeFolder;
          if (!documentRename) {
            const target = await resolveBridgePhotoTarget(db, effectiveContext, wholeBridgeFolder).catch((error: unknown) => {
              console.error("[bridge-photo] selection lookup failed", error);
              return null;
            });
            if (target || bridgeScope || wholeBridgeFolder) {
              const unavailable = "Bridge 셀렉이 최신 상태인지 확인할 수 없습니다. 폴더를 다시 열고 셀렉을 저장해 주세요.";
              const tooRecent = bridgeScope && target?.selected_files.length !== bridgeScope.selectedCount;
              const plan = target && !tooRecent
                ? planBridgePhotoOperation(bridgeIntent, target, Boolean(wholeBridgeFolder))
                : { message: unavailable };
              await mergeAssistantConversationMetadata(db, {
                ownerId: owner.id, conversationId: conversation.id,
                metadata: { pendingBridgePhotoOperation: plan.confirmation ?? null },
              });
              let summary = plan.message;
              let verifiedWork: VerifiedWork | undefined;
              send({ type: "text_delta", messageId, delta: summary });
              if (plan.execute) {
                try {
                  const result = await plan.execute(db);
                  if (result) {
                    verifiedWork = { kind: "record", summary: result.summary, ...(result.finished ? {} : { photoJob: { id: result.projectId, task: "jpg-prep", label: "JPG 정리" } }) };
                    summary += `\n${result.summary}`;
                    send({ type: "text_delta", messageId, delta: `\n${result.summary}` });
                  } else if (plan.href) {
                    send({ type: "ui_action", action: {
                      type: "OPEN_FEATURE", href: plan.href,
                      ...(plan.authorizeLocalJpgPrep ? { authorizeLocalJpgPrep: true } : {}),
                    } });
                  }
                } catch (error) {
                  const detail = error instanceof Error ? error.message : "사진 작업을 시작하지 못했습니다.";
                  summary += `\n${detail}`;
                  send({ type: "text_delta", messageId, delta: `\n${detail}` });
                }
              }
              await saveTurnAssistant(summary, { blocks: [{ type: "text", text: summary }], routeDecision: "BRIDGE_PHOTO_OPERATION",
                ...(verifiedWork ? { verifiedWork: [verifiedWork] } : {}),
              });
              return;
            }
          }
        }

        // The older NAS command flow is an outage fallback for commands outside the Bridge rules.
        if (photoDirectTurn) {
          const directCommand = parsePhotoDirectCommand(rawMessage);
          const photoDirectDeadlineAt = Date.now() + PHOTO_DIRECT_TURN_TIMEOUT_MS;
          const verifiedWork: VerifiedWork[] = [];
          const directExecution = await executePhotoDirectTurn({
            enabled: photoDirectExecutionEnabled,
            userMessage: rawMessage,
            hermesToolNames: [],
            pendingState: pendingPhotoDirectExecution,
            context: effectiveContext,
            dataSource: photoDirectDataSource,
            executeTool: async (name, toolInput, toolContext) => {
              const id = crypto.randomUUID();
              const startedAt = performance.now();
              toolRounds += 1;
              send({ type: "agent_status", status: toolStatus(name) });
              send({ type: "tool_start", tool: name, toolCallId: id });
              const execution = await executePhotoToolBeforeDeadline({
                name,
                deadlineAt: photoDirectDeadlineAt,
                execute: () => executeAgentTool({ id, name, arguments: JSON.stringify(toolInput) }, toolContext),
              });
              toolExecutionMs += performance.now() - startedAt;
              const work = verifiedWorkFromTool(execution.result);
              if (work) verifiedWork.push(work);
              for (const action of execution.uiActions) send({ type: "ui_action", action });
              send({
                type: "tool_result",
                tool: name,
                toolCallId: id,
                success: execution.result.success,
                result: execution.result.success
                  ? execution.result.data || {}
                  : { message: execution.result.error || OLIVIA_FALLBACK_MESSAGES.toolFailureGeneric, code: execution.result.code },
              });
              return { id, execution };
            },
          });

          console.info("[PhotoDirectExecution]", {
            requestId,
            enabled: photoDirectExecutionEnabled,
            guardedTurn: photoDirectTurn,
            handled: directExecution.handled,
            reason: directExecution.reason,
            operation: directCommand?.operation ?? pendingPhotoDirectExecution?.operation ?? null,
            queryCount: directExecution.pendingState?.items.length ?? pendingPhotoDirectExecution?.items.length ?? (directCommand ? 1 : 0),
            candidateCount: directExecution.pendingState?.items[directExecution.pendingState.currentIndex]?.candidates?.length ?? 0,
            pendingStage: directExecution.pendingState?.stage ?? null,
            directToolCalls: directExecution.toolCalls.map((call) => ({ name: call.name, success: call.success, code: call.code })),
            engineRouteReason: engineRoute.reason,
          });

          if (directExecution.handled) {
            const directText = directExecution.text || "사진 작업 요청을 확인했어요.";
            await flushTextAsDeltas(directText, send, messageId);
            await mergeAssistantConversationMetadata(db, {
              ownerId: owner.id,
              conversationId: conversation.id,
              metadata: { pendingPhotoDirectExecution: directExecution.pendingState ?? null },
            });
            chatRouteLabel = "DIRECT_TOOL";
            activeAgentEngine = "legacy";
            console.info(`[CHAT ROUTE] ${chatRouteLabel}`, { requestId, reason: "photo_direct_execution" });
            await saveTurnAssistant(directText, {
              blocks: [{ type: "text", text: directText }],
              agentEngine: "legacy",
              routeDecision: "PHOTO_DIRECT_EXECUTION",
              ...(verifiedWork.length ? { verifiedWork } : {}),
              toolCalls: directExecution.toolCalls.map(({ id, name, success, verification }) => ({ id, name, success, verification })),
            });
            return;
          }
        }

        if (databaseFastPath) {
          const fastText=await resolveDatabaseFastPath(db,message,effectiveContext,oliviaRuntime.todayISO,messageChannel === "web");
          if(fastText){
            send({type:"text_delta",messageId,delta:fastText});
            await saveTurnAssistant(fastText,{blocks:[{type:"text",text:fastText}],routeDecision:"DATABASE_FAST_PATH"});
            return;
          }
        }

        if (persistentAgentRun) {
          const created = await createAgentRun(db, {
            ownerId: owner.id,
            conversationId: conversation.id,
            clientId: effectiveContext.activeClientId,
            workflowRunId: effectiveContext.activeProjectId,
            goal: rawMessage,
            runType: inferPersistentRunType(message),
            source: "chat",
            idempotencyKey: optionalString(body.clientRequestId) || requestId,
            context: effectiveContext as unknown as Record<string, unknown>,
            metadata: { requestClass, pageContext, clientName: effectiveContext.activeClientName || inferPersistentRunClientName(message) },
          });
          const text = created.duplicate ? "이미 접수된 업무예요. Agent Center에서 진행 상황을 이어서 볼 수 있어요." : "업무를 접수했어요. 페이지를 이동하거나 창을 닫아도 계속 진행하며, 승인이 필요하면 멈추고 알려드릴게요.";
          send({ type: "run_created", run: { id: created.run.id, goal: created.run.goal, status: created.run.status, progress: created.run.progress, currentStepKey: created.run.current_step_key || undefined } });
          send({ type: "text_delta", messageId, delta: text });
          await saveTurnAssistant(text, { blocks: [{ type: "text", text }], agentRunId: created.run.id });
          return;
        }

        // 정해진 규칙으로 답할 수 있는 요청은 먼저 처리한다.
        if (deterministic) {
          send({ type: "text_delta", messageId, delta: deterministic.text });
          for (const action of deterministic.uiActions) send({ type: "ui_action", action });
          await saveTurnAssistant(deterministic.text, { blocks: [{ type: "text", text: deterministic.text }], routeDecision: deterministic.routeDecision });
          return;
        }

        activeAgentEngine = "hermes";
        const hermesTurn = await runHermesTurn({
          db,
          ownerId: owner.id,
          conversationId: conversation.id,
          effectiveContext,
          messageChannel,
          today: oliviaRuntime.todayISO,
          message,
          history,
          historyHint,
          replyContext,
          taughtMemories,
          photoDirectTurn,
          requestId,
          requestClass,
          selectedToolCount: selectedTools.length,
          signal: req.signal,
          messageId,
          send,
          saveTurnAssistant,
          onRouteState: (state) => {
            activeAgentEngine = state.activeAgentEngine;
            chatRouteLabel = state.chatRouteLabel;
            fallbackReason = state.fallbackReason;
          },
          onResolvedContext: (resolved) => {
            resolvedContextForMessage = {
              clientId: resolved.clientId,
              clientName: resolved.clientName,
              clientSelectedAt: resolved.clientSelectedAt,
              clientSource: resolved.clientSource,
              projectId: resolved.projectId,
              projectName: resolved.projectName,
            };
          },
          onFirstToken: (elapsedMs) => { modelFirstTokenMs ??= elapsedMs; },
        });
        if (hermesTurn.handled) return;
        const text = await hermesRequestFailureNotice();
        await flushTextAsDeltas(text, send, messageId);
        await saveTurnAssistant(text, { blocks: [{ type: "text", text }], routeDecision: "HERMES_RULE_FALLBACK" });
      } catch (error) {
        if (req.signal.aborted) {
          console.info("[olivia-v2] response cancelled");
        } else {
          console.error("[olivia-v2] stream failed", error);
          send({
            type: "error",
            message: activeAgentEngine === "hermes" && error instanceof Error
              ? error.message
              : OLIVIA_FALLBACK_MESSAGES.streamFailure,
            retryable: true,
          });
        }
      } finally {
        console.info("[OliviaPerformance]", {
          requestId,
          authMs: Math.round(authMs),
          contextMs: Math.round(contextMs),
          historyMs: Math.round(historyMs),
          firstEventMs: Math.round(firstEventMs ?? 0),
          modelFirstTokenMs: modelFirstTokenMs === undefined ? null : Math.round(modelFirstTokenMs),
          toolExecutionMs: Math.round(toolExecutionMs),
          totalMs: Math.round(performance.now() - requestStartedAt),
          model: activeAgentEngine === "hermes" ? "hermes-agent" : null,
          agentEngine: activeAgentEngine,
          // 요청된 기본 엔진과 실제 라우팅 결과를 함께 남긴다. 둘이 달라도 직접 실행 우회라면
          // 정상 동작이며, 실제 Hermes 장애 폴백일 때만 fallbackReason이 채워진다.
          requestedEngine: engineRoute.requestedEngine,
          actualEngine: activeAgentEngine,
          directToolExecutionEnabled: engineRoute.directToolExecutionEnabled,
          engineRouteReason: engineRoute.reason,
          ...(fallbackReason ? { fallbackReason } : {}),
          requestClass,
          selectedToolCount: selectedTools.length,
          toolRounds,
        });
        closed = true;
        controller.close();
      }
    }),
  });

  return new Response(responseStream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
