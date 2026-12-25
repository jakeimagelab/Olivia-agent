import type { BridgeChatChoice, BridgeChatJob } from "@/lib/photo-bridge/chatPhotoTask";
import type { OliviaUiAction } from "@/lib/olivia/agent/actionTypes";
import type { ConversationEntity, EntityAlias, OliviaPageMode, OliviaRecentAction } from "@/lib/store/oliviaContextStore";

export type OliviaLayoutMode =
  | "idle"
  | "conversation"
  | "workspace"
  | "workspace-chat-expanded"
  | "fullscreen";

export type BridgePhotoMessageBlock =
  | { type: "bridge_photo_choices"; choices: BridgeChatChoice[] }
  | { type: "bridge_photo_job"; job: BridgeChatJob };

/** 오전/오후처럼 답이 정해진 되묻기. 버튼의 value가 그대로 다음 메시지가 된다. */
export type CalendarTimeChoiceBlock = { type: "calendar_time_choices"; choices: BridgeChatChoice[] };

export type OliviaMessageBlock =
  | BridgePhotoMessageBlock
  | CalendarTimeChoiceBlock
  | { type: "text"; text: string }
  | { type: "status"; text: string }
  | { type: "resource_card"; resourceType: string; resourceId: string; temporaryDocumentId?: string; title?: string; summary?: string }
  | { type: "approval"; approvalId: string; summary: string; toolName: string; toolInput: Record<string, unknown>; confirmLabel: string; state?: "pending" | "approved" | "cancelled" | "error" | "replaced" }
  | { type: "action"; label: string; action: OliviaUiAction }
  // 채팅 안에서 실제 작업(파일시스템 접근 등 브라우저 전용 로직)을 끝까지 수행하는 카드 —
  // flowId는 opaque 참조일 뿐, 실제 진행 상태는 client-only 스토어(예: useSelectMatchChatStore)에
  // 있다. FileSystemHandle 등 직렬화 불가능한 값은 절대 이 블록에 담지 않는다(메시지는 JSON으로
  // 저장/캐시됨). task는 문자열 유니온으로 다른 도구를 같은 패턴에 추가할 때 이어붙인다.
  // task는 Inline Tool Registry(lib/olivia/inline-tools)의 등록 id를 가리키는 opaque 문자열이다
  // — 새 도구가 추가돼도 이 파일을 다시 열 필요가 없도록 리터럴 유니온으로 제한하지 않는다.
  | { type: "client_task"; flowId: string; task: string; state?: "pending" | "in_progress" | "done" | "cancelled" | "error" }
  | { type: "error"; message: string; retryable: boolean }
  // 촬영일이 지났는데 워크플로우가 아직 "촬영" 단계에 머물러 있는 고객을 홈 채팅에서 먼저
  // 물어보는 카드 — /api/olivia/shoot-confirmations가 감지해서 만든 insight 1건과 대응된다.
  | { type: "shoot_confirm"; insightId: string; workflowRunId: string; clientName: string; shootDate: string; state?: "pending" | "confirmed" | "snoozed" | "error" }
  // PHASE 4 작업 2(2026-09-25) — guarded 턴(텍스트를 실시간으로 안 흘리는 턴)에서 agent_status/
  // tool_start/tool_result를 진행 타임라인으로 보여준다. 새 이벤트를 만들지 않고 기존 스트림
  // 이벤트를 프런트에서 이 블록으로 누적한다(lib/store/useOliviaConversationStore.ts).
  | { type: "progress"; steps: OliviaProgressStep[] }
  | HomeAskBlock;

/** 홈 채팅에서 올리비아가 먼저 묻는 카드. 답한 내용까지 서버에 저장해 다시 묻지 않는다. */
export type HomeAskBlock = {
  type: "home_ask";
  askId: string;
  /** expired: 답하기 전에 다른 곳에서 이미 처리됐거나 새 카드로 다시 물은 상태 */
  state: "pending" | "done" | "later" | "expired";
  error?: string;
  /** 답한 뒤 말풍선 자리에 남기는 한 줄 결과 */
  result?: string;
} & (
  | { kind: "schedule_overdue"; taskId: string; title: string; date: string; time: string | null }
  | { kind: "jpg_approval" | "stale_approvals"; projects: { id: string; name: string }[] }
);

export type OliviaProgressStep = { id: string; label: string; state: "active" | "done" | "error"; toolCallId?: string };

export type OliviaMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  blocks: OliviaMessageBlock[];
  createdAt?: string;
  status?: "sending" | "streaming" | "complete" | "stopped" | "error";
  clientRequestId?: string;
  channel?: "web" | "telegram" | "kakao" | "voice";
  externalMessageId?: string;
  deliveryStatus?: "queued" | "sent" | "accepted" | "delivered" | "failed";
  attachments?: import("@/lib/olivia/chatAttachments").OliviaChatAttachment[];
  // PHASE 4 작업 1(2026-09-25) — Hermes 실패 시 legacy로 폴백했는지를 화면에 보이게 한다.
  // 예전엔 fallbackReason이 서버 로그에만 남아서 대표가 몇 주 뒤에야(HERMES_BASE_URL이
  // Tailscale IP로 잘못 박혀 있던 사고) 알아챘다 — 이제 message_complete 이벤트로 그대로 보낸다.
  agentEngine?: "hermes" | "legacy";
  fallbackReason?: string;
  verifiedWorkSummary?: string;
};

export type OliviaV2Message = OliviaMessage;

export type OliviaContextSnapshot = {
  pathname?: string;
  activeClientId?: string;
  activeClientName?: string;
  /** 화면에서 현재 고객을 실제로 선택한 시각. 구버전 클라이언트는 보내지 않아도 된다. */
  activeClientSelectedAt?: string;
  /** 현재 고객이 어떤 근거로 정해졌는지. 채팅 배너의 설명과 충돌 방지에 쓴다. */
  activeClientSource?: "screen" | "conversation" | "explicit";
  activeProjectId?: string;
  activeProjectName?: string;
  activeWorkspace?: string;
  photoTool?: import("@/lib/photo-bridge/openPhotoTool").OpenPhotoToolContext;
  bridgeSelection?: import("@/lib/photo-bridge/sharedSelection").OliviaBridgeSelectionContext;
  runningBridgePhotoJobs?: string[];
  finishedBridgePhotoJobs?: string[];
  activeResourceId?: string;
  selectedEntityType?: string;
  selectedEntityId?: string;
  selectedScheduleId?: string;
  recentActions: OliviaRecentAction[];
  recentEntities?: ConversationEntity[];
  aliases?: Record<string, EntityAlias>;
  revision: number;
  lastTool?: string;
  lastIntent?: string;
  currentDocumentId?: string;
  currentDocumentType?: string;
  currentDocumentTitle?: string;
  // 견적 Chat-native Workflow(PHASE 2) — 지금 열려 있는 문서의 실시간 합계/미저장 편집 여부.
  // 모델이 총액을 스스로 계산해서 말하지 않고 이 값을 그대로 전달하게 하기 위함(스펙 §21).
  currentDocumentTotal?: number;
  currentDocumentDirty?: boolean;
  pageMode?: OliviaPageMode;
  capabilities?: string[];
  selectedRowId?: string;
  selectedSceneId?: string;
  documentStatus?: string;
  brand?: string;
  canEdit?: boolean;
  canComplete?: boolean;
  canPublish?: boolean;
  canFinalize?: boolean;
  /** 현재 turn의 사용자 원문. 견적 모드처럼 원문 단어 자체가 규칙인 domain guard에서만 사용한다. */
  currentRequestText?: string;
  /** 서버가 주입하는 현재 대화 ID. 모델 프롬프트에는 노출하지 않고 mutation 멱등성에만 쓴다. */
  currentConversationId?: string;
};

export type OliviaToolCall = { id: string; name: string; arguments: string };

// Agent 실행 구조 개편(2026-08-31) — "실행했다고 생각함"과 "실제 결과를 확인함"을 구분한다.
// success는 여전히 "요청의 핵심 목적을 달성했는가"를 뜻하고, verification은 그 판단을 뒷받침하는
// 개별 신호들이다. 전부 optional이라 verification 없이 반환하는 기존 tool도 그대로 동작한다.
export type OliviaToolVerification = {
  executed?: boolean;
  persisted?: boolean;
  uiUpdated?: boolean;
  linked?: boolean;
  resourceExists?: boolean;
  verifiedAt?: string;
  details?: Record<string, boolean | string | number | null>;
};

export type OliviaToolResult = {
  tool: string;
  success: boolean;
  data?: Record<string, unknown>;
  error?: string;
  code?: string;
  details?: Record<string, unknown>;
  verification?: OliviaToolVerification;
};

export type OliviaAgentToolExecution = {
  result: OliviaToolResult;
  uiActions: OliviaUiAction[];
};

export type OliviaRunStreamPayload = {
  id: string;
  goal?: string;
  status?: string;
  progress?: number;
  currentStepKey?: string;
  message?: string;
};

export type OliviaStreamEvent =
  | { type: "message_start"; messageId: string; conversationId?: string }
  | { type: "text_delta"; messageId: string; delta: string }
  | { type: "agent_status"; status: string }
  | { type: "tool_start"; tool: string; toolCallId: string }
  | { type: "tool_result"; tool: string; toolCallId: string; success: boolean; result?: unknown }
  | { type: "calendar_updated" }
  | { type: "ui_action"; action: OliviaUiAction }
  | { type: "bridge_photo_block"; messageId: string; block: BridgePhotoMessageBlock }
  | { type: "choice_block"; messageId: string; block: CalendarTimeChoiceBlock }
  | {
      type: "message_complete";
      messageId: string;
      conversationId?: string;
      persistedMessageId?: string;
      /** [임시 진단] 이번 응답을 실제로 만든 Brain. production에서는 절대 채우지 않는다 —
       * 사용자에게 내부 구조를 노출하지 않기 위한 개발 전용 필드. */
      chatRoute?: "HERMES" | "FALLBACK" | "LEGACY_GPT" | "DIRECT_TOOL";
      /** PHASE 4 작업 1 — chatRoute와 달리 dev 전용이 아니다. 폴백이 실제로 일어났을 때
       * 대표가 그 자리에서 바로 알아야 한다(운영 진단 목적이 아니라 신뢰성 표시 목적). */
      agentEngine?: "hermes" | "legacy";
      fallbackReason?: string;
      verifiedWorkSummary?: string;
      finalText?: string;
      resolvedContext?: {
        clientId?: string;
        clientName?: string;
        clientSelectedAt?: string;
        clientSource?: "screen" | "conversation" | "explicit";
        projectId?: string;
        projectName?: string;
      };
    }
  | { type: "run_created"; run: OliviaRunStreamPayload }
  | { type: "run_updated"; run: OliviaRunStreamPayload }
  | { type: "run_step_updated"; run: OliviaRunStreamPayload }
  | { type: "run_waiting_approval"; run: OliviaRunStreamPayload }
  | { type: "run_completed"; run: OliviaRunStreamPayload }
  | { type: "run_failed"; run: OliviaRunStreamPayload }
  | { type: "error"; message: string; retryable: boolean };

export function messageText(message: OliviaV2Message) {
  if (message.content) return message.content;
  return message.blocks
    .filter((block): block is Extract<OliviaMessageBlock, { type: "text" }> => block.type === "text")
    .map((block) => block.text)
    .join("");
}
