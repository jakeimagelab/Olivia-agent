"use client";

import { OliviaBridgePhotoProgress } from "./OliviaBridgePhotoProgress";
import { bridgeChoiceCardState } from "@/lib/photo-bridge/chatPhotoReply";
import { isHomeAskHidden, OliviaHomeAskCard } from "./OliviaHomeAskCard";
import { useDictation } from "./useDictation";
import { chatDateLabel, NAS_NOTICE_TEXT, useNasNoticeStore } from "@/lib/olivia/mobile/chatNotices";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Maximize2, Mic, Minimize2, Minus, Paperclip, Plus, Search, Square } from "lucide-react";
import { MarkdownText, OliviaIcon } from "@/components/olivia/OliviaChatPrimitives";
import { messageText, type OliviaMessageBlock } from "@/lib/olivia/v2/types";
import { executeOliviaAction } from "@/lib/olivia/agent/actionRouter";
import { useOliviaConversationStore } from "@/lib/store/useOliviaConversationStore";
import { currentOpenPhotoTool, useOpenPhotoTools } from "@/lib/photo-bridge/openPhotoTool";
import { useOliviaDesktopStore } from "@/lib/store/useOliviaDesktopStore";
import { useOliviaChatDockStore } from "@/lib/store/useOliviaChatDockStore";
import { useOliviaLayoutStore } from "@/lib/store/useOliviaLayoutStore";
import { buildConversationExchanges } from "@/lib/olivia/conversationTimeline";
import { OliviaConversationGuide, OliviaConversationNavigator } from "@/components/olivia-v2/OliviaConversationNavigation";
import OliviaEngineBackground from "@/components/olivia-v2/OliviaEngineBackground";
// index.ts를 통해 import한다(registry.ts를 직접 import하면 안 됨) — index.ts가 builtins.ts를
// re-export하면서 select_match 등록 side effect를 트리거하기 때문이다.
import { getInlineTool } from "@/lib/olivia/inline-tools";
import OliviaChatContextBanner from "@/components/olivia/OliviaChatContextBanner";
import { useOliviaDesktopEffectiveActiveApp } from "@/components/olivia-os/useOliviaDesktopEffectiveActiveApp";
import { DESKTOP_APP_SUGGESTIONS } from "@/components/olivia-os/oliviaDesktopSuggestions";
import { OliviaChatAttachmentTray, OliviaChatMessageAttachments, type PendingOliviaAttachment } from "@/components/olivia/OliviaChatAttachments";
import { getSupabase } from "@/lib/supabase";
import {
  OLIVIA_ATTACHMENT_MAX_FILES,
  validateOliviaAttachmentBatch,
  type OliviaChatAttachment,
} from "@/lib/olivia/chatAttachments";
import { OLIVIA_CONVERSATION_POLL_INTERVAL_MS, shouldRunVisiblePoll } from "@/lib/client/visiblePolling";
import { useHermesState } from "@/lib/system-status/useHermesState";

const DEFAULT_SUGGESTIONS = ["프로젝트 요약해줘", "일정 확인 및 정리", "보고서 초안 작성", "고객 응대 문구 추천"];
const DESKTOP_HOME_SUGGESTIONS = ["오늘 일정 알려줘", "JPG 정리해", "견적서 만들어", "어제 뭐 했지?"];
const MOBILE_SUGGESTIONS = ["견적 만들어줘", "오늘 일정 알려줘", "메모 남겨줘"];

// PHASE 4 작업 1(2026-09-25) — Hermes 실패 뒤 안전한 대체 경로로 처리했음을 접었다 펼치는 배지로 보여준다.
// 사유는 lib/hermes/client.ts의 단계별 타임아웃 문구(connect/first_event/idle/total)를 그대로
// 쓴다 — 이미 자연어라 새로 다듬지 않는다.
function FallbackBadge({ reason, verifiedWorkSummary }: { reason: string; verifiedWorkSummary?: string }) {
  const [expanded, setExpanded] = useState(false);
  const summary = verifiedWorkSummary?.split("\n")[0] || "처리 결과 확인 필요";
  return (
    <div className="olivia-fallback-badge">
      <button type="button" className="olivia-fallback-badge__toggle" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
        ⚠️ {summary} · {expanded ? "접기" : "사유 보기"}
      </button>
      {expanded ? <p className="olivia-fallback-badge__reason">{reason}</p> : null}
    </div>
  );
}

// PHASE 4 작업 2 — guarded 턴에서 텍스트 대신(또는 텍스트가 나오기 전) 보여주는 진행 타임라인.
function bridgeChoiceLabel(text: string, messages: ReturnType<typeof useOliviaConversationStore.getState>["messages"]) {
  if (text.startsWith("사진 작업 이어서 ")) return "다음 사진 작업 진행";
  if (!text.startsWith("사진 작업 선택 ")) return text;
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.type !== "bridge_photo_choices") continue;
      const choice = block.choices.find(({ value }) => value === text);
      if (choice) return choice.label;
    }
  }
  return "사진 작업 확인";
}

function ProgressTimeline({ steps }: { steps: Extract<OliviaMessageBlock, { type: "progress" }>["steps"] }) {
  if (!steps.length) return null;
  return (
    <div className="olivia-progress-timeline">
      {steps.map((step) => (
        <div key={step.id} className={`olivia-progress-timeline__step is-${step.state}`}>
          <span className="olivia-progress-timeline__step-icon">{step.state === "active" ? "●" : step.state === "error" ? "✗" : "✓"}</span>
          <span>{step.label}</span>
        </div>
      ))}
    </div>
  );
}

function openDesktopResource(block: Extract<OliviaMessageBlock, { type: "resource_card" }>) {
  const workspace = block.resourceType === "storyboard"
    ? "conti"
    : block.resourceType === "quote" || block.resourceType === "contract"
      ? block.resourceType
      : undefined;
  if (!workspace) return;
  const prefix = block.resourceType === "storyboard" ? ["storyboard:", "conti:"] : [`${block.resourceType}:`];
  const matchedPrefix = prefix.find((candidate) => block.resourceId.startsWith(candidate));
  const resourceId = matchedPrefix ? block.resourceId.slice(matchedPrefix.length) : block.resourceId;
  executeOliviaAction({ type: "OPEN_WORKSPACE", workspace, resourceId });
}

export default function OliviaConversation({ variant = "main", showExpandToggle = false, onMinimize }: { variant?: "main" | "workspace" | "drawer" | "home" | "mobile"; showExpandToggle?: boolean; onMinimize?: () => void }) {
  const hermes = useHermesState();
  const messages = useOliviaConversationStore((state) => state.messages);
  const conversationId = useOliviaConversationStore((state) => state.conversationId);
  const activeDockId = useOliviaChatDockStore((state) => state.activeDockId);
  // OLIVIA OS Phase 3 §27 — 지금 포커스된(또는 Olivia 자신에 포커스가 가 있다면 직전에 보던)
  // Desktop 앱이 있으면 그 앱 전용 제안으로 바꾼다. Desktop 밖(다른 라우트)에서는 이 값이 항상
  // null이라 기존 기본값 그대로 나온다.
  const effectiveDesktopApp = useOliviaDesktopEffectiveActiveApp();
  const tools = useOpenPhotoTools((state) => state.tools);
  const photoTool = useOliviaDesktopStore((state) => currentOpenPhotoTool(tools, state.windows));
  const jpgTool = variant !== "mobile" && photoTool?.context.tool === "jpg-prep" ? photoTool : undefined;
  const suggestions = jpgTool ? ["미리보기", "JPG정리 실행", "Bridge로"] : activeDockId === "desktop-home"
    ? DESKTOP_HOME_SUGGESTIONS
    : variant === "mobile"
      ? MOBILE_SUGGESTIONS
      : (effectiveDesktopApp && DESKTOP_APP_SUGGESTIONS[effectiveDesktopApp.appId]) || DEFAULT_SUGGESTIONS;
  const isHydrated = useOliviaConversationStore((state) => state.isHydrated);
  const isSending = useOliviaConversationStore((state) => state.isSending);
  const isStreaming = useOliviaConversationStore((state) => state.isStreaming);
  const agentStatus = useOliviaConversationStore((state) => state.agentStatus);
  const hydrate = useOliviaConversationStore((state) => state.hydrate);
  const refreshConversation = useOliviaConversationStore((state) => state.refreshConversation);
  const sendMessage = useOliviaConversationStore((state) => state.sendMessage);
  const useSuggestion = (prompt: string) => {
    if (jpgTool && prompt === "Bridge로") {
      useOliviaDesktopStore.getState().focusWindow(jpgTool.context.windowId);
      jpgTool.onReturn();
    } else void sendMessage(prompt);
  };
  const stopResponse = useOliviaConversationStore((state) => state.stopResponse);
  const retryLast = useOliviaConversationStore((state) => state.retryLast);
  const startNewConversation = useOliviaConversationStore((state) => state.startNewConversation);
  const approveAction = useOliviaConversationStore((state) => state.approveAction);
  const cancelApproval = useOliviaConversationStore((state) => state.cancelApproval);
  const confirmShootConfirmation = useOliviaConversationStore((state) => state.confirmShootConfirmation);
  const snoozeShootConfirmation = useOliviaConversationStore((state) => state.snoozeShootConfirmation);
  const appendMessage = useOliviaConversationStore((state) => state.appendMessage);
  const layoutMode = useOliviaLayoutStore((state) => state.mode);
  const chatFocused = useOliviaLayoutStore((state) => state.chatFocused);
  const setChatFocused = useOliviaLayoutStore((state) => state.setChatFocused);
  const expandWorkspaceChat = useOliviaLayoutStore((state) => state.expandWorkspaceChat);
  const collapseWorkspaceChat = useOliviaLayoutStore((state) => state.collapseWorkspaceChat);
  // Olivia 2.0 Phase 1 — draft는 로컬 state가 아니라 공유 store(useOliviaConversationStore)에
  // 둔다. 홈 ↔ 다른 워크스페이스 라우트 전환은 이 컴포넌트를 portal로 다른 DOM 노드에 옮기는
  // 순간이라(OliviaWorkspaceShell), 컴포넌트 fiber 보존 여부에 기대지 않아야 타이핑 중이던
  // 내용이 어떤 전환에서도 사라지지 않는다.
  const input = useOliviaConversationStore((state) => state.draft);
  const setInput = useOliviaConversationStore((state) => state.setDraft);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const messageRefs = useRef(new Map<string, HTMLElement>());
  const scrollFrameRef = useRef<number | null>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isComposingRef = useRef(false);
  const exchanges = useMemo(() => buildConversationExchanges(messages), [messages]);
  // 좁은 PWA 화면에서는 이 세로 가이드가 말풍선 폭을 빼앗는다. 대화 기록 탐색은 데스크탑
  // 전용으로 남기고, 모바일은 메시지 영역 전체를 사용한다.
  const showConversationGuide = variant !== "home" && variant !== "mobile" && exchanges.length >= 4;
  const [activeMessageId, setActiveMessageId] = useState<string>();
  const [selectedGuideId, setSelectedGuideId] = useState<string>();
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState<PendingOliviaAttachment[]>([]);
  const pendingAttachmentsRef = useRef<PendingOliviaAttachment[]>([]);
  pendingAttachmentsRef.current = pendingAttachments;
  const [attachmentError, setAttachmentError] = useState("");
  const [conversationSurfaceVisible, setConversationSurfaceVisible] = useState(false);
  const [processingApprovalIds, setProcessingApprovalIds] = useState<Set<string>>(() => new Set());
  const lastMessageCountRef = useRef(0);
  // 페이지를 처음 열어서 캐시/서버 기록이 아직 하나도 안 채워진 0 → N으로 바뀌는 첫 순간을
  // 따로 구분한다. 이걸 안 하면 "방금 내가 보낸 메시지"랑 똑같은 조건(0에서 늘어남)으로 오인해서,
  // 기록의 마지막 메시지가 assistant면 "위로 스크롤해서 읽는 중"으로 잘못 판단해 맨 아래로
  // 안 붙이고 "새 메시지 ↓" 버튼만 뜬 채로 멈춰 있었다 — 스플래시 직후 보이던 깜빡임의 정체.
  const hasDoneInitialScrollRef = useRef(false);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const list = listRef.current;
    if (!list) return;
    list.scrollTo({ top: list.scrollHeight, behavior });
    setShowJumpToBottom(false);
  }, []);

  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof IntersectionObserver === "undefined") return;
    let wasVisible = false;
    let frame: number | null = null;
    const observer = new IntersectionObserver(([entry]) => {
      const isVisible = Boolean(
        entry?.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0,
      );
      setConversationSurfaceVisible((current) => current === isVisible ? current : isVisible);
      if (isVisible && !wasVisible) {
        if (frame != null) cancelAnimationFrame(frame);
        // OliviaConversation은 닫힐 때 unmount되지 않고 폭 0 또는 display:none 상태로 남는다.
        // 다시 보이는 첫 프레임에 새 컨테이너의 실제 높이가 확정되므로 그때 최신 대화로 맞춘다.
        frame = requestAnimationFrame(() => {
          frame = null;
          scrollToBottom("auto");
        });
      }
      wasVisible = isVisible;
    });
    observer.observe(list);
    return () => {
      observer.disconnect();
      if (frame != null) cancelAnimationFrame(frame);
    };
  }, [scrollToBottom]);

  useEffect(() => {
    if (!activeDockId) return;
    // 하나의 persistent portal host가 홈/워크스페이스/OS 창 사이를 이동하므로 메시지 배열은
    // 그대로다. dock 변경 자체를 진입으로 보고, 이동이 끝난 다음 프레임에 최신 대화를 보인다.
    const frame = requestAnimationFrame(() => scrollToBottom("auto"));
    return () => cancelAnimationFrame(frame);
  }, [activeDockId, scrollToBottom]);

  useEffect(() => { void hydrate(); }, [hydrate]);
  useEffect(() => {
    if (!conversationId || !isHydrated || !conversationSurfaceVisible) return;
    const refresh = () => {
      const state = useOliviaConversationStore.getState();
      if (!shouldRunVisiblePoll({
        enabled: !state.isSending && !state.isStreaming,
        surfaceVisible: conversationSurfaceVisible,
        documentVisibility: document.visibilityState,
      })) return;
      void refreshConversation().catch(() => undefined);
    };
    const onFocus = () => refresh();
    const onVisibility = () => refresh();

    refresh();
    const pollTimer = window.setInterval(refresh, OLIVIA_CONVERSATION_POLL_INTERVAL_MS);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(pollTimer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [conversationId, conversationSurfaceVisible, isHydrated, refreshConversation]);
  useEffect(() => {
    // 홈 채팅에 한정 — 촬영일이 지났는데 아직 "촬영" 단계인 프로젝트가 있으면 올리비아가
    // 먼저 물어보는 메시지를 대화 맨 끝에 꽂아 넣는다. 이미 같은 insight로 물어본 적 있으면
    // (메시지 목록에 이미 있으면) 다시 안 넣는다.
    // 데스크톱 홈은 지난 일정·승인 대기 두 가지만 먼저 묻는다(app/api/olivia/home-asks).
    if (variant !== "home" || activeDockId === "desktop-home" || !isHydrated) return;
    let cancelled = false;
    fetch("/api/olivia/shoot-confirmations")
      .then((response) => response.json())
      .then((payload) => {
        if (cancelled || !payload?.ok) return;
        const existingIds = new Set(
          useOliviaConversationStore.getState().messages
            .flatMap((message) => message.blocks)
            .filter((block): block is Extract<typeof block, { type: "shoot_confirm" }> => block.type === "shoot_confirm")
            .map((block) => block.insightId),
        );
        for (const item of payload.items ?? []) {
          if (existingIds.has(item.insightId)) continue;
          appendMessage({
            id: `shoot-confirm:${item.insightId}`,
            role: "assistant",
            content: "",
            status: "complete",
            blocks: [{ type: "shoot_confirm", insightId: item.insightId, workflowRunId: item.workflowRunId, clientName: item.clientName, shootDate: item.shootDate, state: "pending" }],
          });
        }
      })
      .catch((error) => { console.error("[OLIVIA] Suppressed promise rejection", error); });
    return () => { cancelled = true; };
  }, [variant, activeDockId, isHydrated, appendMessage]);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const lastMessage = messages.at(-1);

    // 캐시/서버 기록을 처음 채우는 순간(0 → N)은 "방금 보낸 메시지"나 "위로 스크롤해서
    // 읽는 중" 판단 없이 무조건 바닥으로 스냅한다 — 대화 진입 시 항상 최신 메시지부터 보여야 한다.
    if (!hasDoneInitialScrollRef.current && messages.length > 0) {
      hasDoneInitialScrollRef.current = true;
      lastMessageCountRef.current = messages.length;
      list.scrollTo({ top: list.scrollHeight, behavior: "auto" });
      setShowJumpToBottom(false);
      return;
    }

    // 사용자가 방금 직접 보낸 메시지는 현재 스크롤 위치와 무관하게 무조건 하단으로 이동한다.
    const justSentOwnMessage = messages.length > lastMessageCountRef.current && lastMessage?.role === "user";
    lastMessageCountRef.current = messages.length;

    const distanceFromBottom = list.scrollHeight - list.scrollTop - list.clientHeight;
    // 사용자가 위로 스크롤해서 이전 대화를 읽고 있으면, 스트리밍 중이라도 바닥으로 끌어당기지 않는다.
    if (!justSentOwnMessage && distanceFromBottom > 120) {
      setShowJumpToBottom(true);
      return;
    }
    // "smooth"는 애니메이션이 끝나기 전에 다음 메시지(스트리밍 delta 등)가 도착하면 그 시점의
    // scrollTop이 아직 바닥에 안 닿은 상태라 distanceFromBottom이 120을 넘는 것으로 잘못 측정돼
    // "사용자가 위로 스크롤 중"으로 오판하고 자동 스크롤을 멈추는 경합이 있었다(2026-08-29 사용자
    // 리포트: "이미 맨 아래에 있는데도 새 답변이 오면 안 내려감"). 항상 즉시 이동으로 바꿔 경합을 없앤다.
    list.scrollTo({ top: list.scrollHeight, behavior: "auto" });
    setShowJumpToBottom(false);
  }, [messages, isStreaming, agentStatus]);
  useEffect(() => () => {
    if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
    for (const item of pendingAttachmentsRef.current) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  }, []);
  useEffect(() => {
    if (!activeMessageId && exchanges.length) setActiveMessageId(exchanges.at(-1)?.userMessageId);
  }, [activeMessageId, exchanges]);
  useEffect(() => {
    if (selectedGuideId && !exchanges.some((exchange) => exchange.userMessageId === selectedGuideId)) {
      setSelectedGuideId(undefined);
    }
  }, [exchanges, selectedGuideId]);
  useEffect(() => {
    if (!selectedGuideId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSelectedGuideId(undefined);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedGuideId]);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const updateActive = () => {
      scrollFrameRef.current = null;
      const targetY = list.getBoundingClientRect().top + Math.min(150, list.clientHeight * .3);
      let closestId = exchanges.at(-1)?.userMessageId;
      let closestDistance = Number.POSITIVE_INFINITY;
      for (const exchange of exchanges) {
        const element = messageRefs.current.get(exchange.userMessageId);
        if (!element) continue;
        const distance = Math.abs(element.getBoundingClientRect().top - targetY);
        if (distance < closestDistance) { closestDistance = distance; closestId = exchange.userMessageId; }
      }
      if (closestId) setActiveMessageId((current) => current === closestId ? current : closestId);
      const distanceFromBottom = list.scrollHeight - list.scrollTop - list.clientHeight;
      if (distanceFromBottom < 120) setShowJumpToBottom(false);
    };
    const onScroll = () => {
      if (scrollFrameRef.current == null) scrollFrameRef.current = requestAnimationFrame(updateActive);
    };
    updateActive();
    list.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      list.removeEventListener("scroll", onScroll);
      if (scrollFrameRef.current != null) cancelAnimationFrame(scrollFrameRef.current);
    };
  }, [exchanges]);

  const scrollToMessage = useCallback((messageId: string) => {
    messageRefs.current.get(messageId)?.scrollIntoView({ behavior: "smooth", block: "start" });
    setActiveMessageId(messageId);
  }, []);

  const isHome = variant === "home";
  const isDesktopHome = activeDockId === "desktop-home";
  const isMobile = variant === "mobile";
  const isEmpty = messages.length === 0;
  const localNasNotice = useNasNoticeStore((state) => isMobile ? state.notice : null);
  // 워커가 대화에 이미 같은 말을 남겼으면 휴대폰의 안내를 한 번 더 보여주지 않는다.
  const nasNotice = localNasNotice?.state === "back" && messages.some(({ content, createdAt }) => content === NAS_NOTICE_TEXT.back && Math.abs(Date.parse(createdAt ?? "") - localNasNotice.at) < 30 * 60_000) ? null : localNasNotice;
  // 안내가 나온 자리의 메시지가 지금 대화에 없으면(새 대화) 맨 아래에 보여준다.
  const noticeAnchor = nasNotice && messages.some(({ id }) => id === nasNotice.anchorId) ? nasNotice.anchorId : messages.at(-1)?.id;
  const nasLine = nasNotice ? <p className="olivia-chat-notice" data-state={nasNotice.state} role="status">{NAS_NOTICE_TEXT[nasNotice.state]}</p> : null;
  // 채팅창 테두리 애니메이션 상태 — 실제 대화 상태(isStreaming/chatFocused/입력값)에만
  // 연결한다. 가짜 setTimeout으로 만든 상태가 아니라 스토어가 이미 들고 있는 값 그대로다.
  const borderState = isStreaming ? "thinking" : chatFocused || input.trim().length > 0 ? "typing" : "idle";

  const submit = () => {
    dictation.stop();
    const attachments = pendingAttachments.flatMap((item) => item.status === "ready" && item.attachment ? [item.attachment] : []);
    const content = input.trim();
    if ((!content && !attachments.length) || isSending || pendingAttachments.some((item) => item.status === "uploading")) return;
    setInput("");
    for (const item of pendingAttachments) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    setPendingAttachments([]);
    setAttachmentError("");
    if (textareaRef.current) textareaRef.current.style.height = "auto";
    void sendMessage(content, attachments);
  };

  const uploadAttachment = useCallback(async (localId: string, file: File) => {
    setPendingAttachments((items) => items.map((item) => item.localId === localId ? { ...item, status: "uploading", error: undefined } : item));
    try {
      const sessionResponse = await fetch("/api/olivia/attachments/upload-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: file.name, mimeType: file.type || "application/octet-stream", fileSize: file.size }),
      });
      const session = await sessionResponse.json().catch(() => null);
      if (!sessionResponse.ok || !session?.ok) throw new Error(session?.error || "첨부를 준비하지 못했어요.");
      const { error: uploadError } = await getSupabase().storage.from(session.bucket)
        .uploadToSignedUrl(session.storagePath, session.token, file, { contentType: file.type || "application/octet-stream", upsert: false });
      if (uploadError) throw uploadError;
      const signResponse = await fetch("/api/olivia/attachments/sign", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ storagePath: session.storagePath }),
      });
      const signed = await signResponse.json().catch(() => null);
      if (!signResponse.ok || !signed?.ok) throw new Error(signed?.error || "첨부를 확인하지 못했어요.");
      const attachment: OliviaChatAttachment = {
        id: session.id, storagePath: session.storagePath, fileName: session.fileName,
        mimeType: session.mimeType, sizeBytes: session.sizeBytes, kind: session.kind,
        analysisStatus: session.analysisStatus, downloadUrl: signed.downloadUrl,
      };
      setPendingAttachments((items) => items.map((item) => item.localId === localId ? { ...item, status: "ready", attachment } : item));
    } catch (error) {
      setPendingAttachments((items) => items.map((item) => item.localId === localId ? { ...item, status: "error", error: error instanceof Error ? error.message : "업로드하지 못했어요." } : item));
    }
  }, []);

  const addAttachments = (files: File[]) => {
    const currentFiles = pendingAttachments.map((item) => item.file);
    const selected = files.slice(0, Math.max(0, OLIVIA_ATTACHMENT_MAX_FILES - currentFiles.length));
    const validationError = validateOliviaAttachmentBatch([...currentFiles, ...selected]);
    if (validationError) { setAttachmentError(validationError); return; }
    setAttachmentError("");
    const next = selected.map((file) => ({
      localId: crypto.randomUUID(), file,
      previewUrl: file.type.startsWith("image/") ? URL.createObjectURL(file) : undefined,
      status: "uploading" as const,
    }));
    setPendingAttachments((items) => [...items, ...next]);
    void Promise.all(next.map((item) => uploadAttachment(item.localId, item.file)));
  };

  const removeAttachment = (localId: string) => setPendingAttachments((items) => {
    const target = items.find((item) => item.localId === localId);
    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
    return items.filter((item) => item.localId !== localId);
  });

  const onInput = (value: string) => {
    setInput(value);
    const list = listRef.current;
    // 입력창(composer)이 여러 줄로 늘어나면 메시지 목록의 실제 높이가 줄어든다 — 스크롤 위치는
    // 그대로라서 바닥에 붙어있던 마지막 메시지가 늘어난 입력창 뒤로 가려 보인다. 늘어나기
    // 직전에 바닥 근처였는지 미리 재서, 늘어난 뒤에도 계속 바닥에 붙어 있게 한다. 위로 스크롤해
    // 이전 대화를 읽는 중이면(120px 이상 떨어짐) 건드리지 않는다.
    const wasNearBottom = list ? list.scrollHeight - list.scrollTop - list.clientHeight <= 120 : false;
    requestAnimationFrame(() => {
      const element = textareaRef.current;
      if (!element) return;
      element.style.height = "auto";
      // 모바일은 한 손 입력을 위해 넓게 시작하되 5줄을 넘기면 입력창 안에서만 스크롤한다.
      element.style.height = `${Math.min(element.scrollHeight, isDesktopHome ? 84 : isMobile ? 124 : 152)}px`;
      if (wasNearBottom && list) list.scrollTo({ top: list.scrollHeight, behavior: "auto" });
    });
  };

  const dictation = useDictation(onInput);
  const { stop: stopDictation } = dictation;
  // 홈을 떠나면 마이크 버튼이 보이지 않으므로 듣기도 멈춘다.
  const hasMic = isDesktopHome || activeDockId === "mobile-os";
  const [micHint, setMicHint] = useState(false);
  useEffect(() => { if (!hasMic) stopDictation(); }, [hasMic, stopDictation]);

  const prefillHomePrompt = (prefix: string) => {
    onInput(prefix);
    requestAnimationFrame(() => textareaRef.current?.focus());
  };

  return (
    <section
      className={`olivia-conversation olivia-conversation--${variant}`}
      data-olivia-surface={variant}
      data-message-count={messages.length}
      data-border-state={borderState}
    >
      <header className="olivia-conversation__header">
          <div className="olivia-conversation__identity">
            <span className={`olivia-core-mark${isStreaming ? " is-thinking" : ""}`}><OliviaIcon size={15} /></span>
            <div>
              <strong>{isHome ? "Olivia Agent" : "OLIVIA"}</strong>
              <small>{isStreaming ? agentStatus || "답변 작성 중…" : isMobile ? "업무 명령 채팅" : isDesktopHome ? "" : isHome ? "업무 파트너" : "Context-aware agent"}</small>
            </div>
          </div>
          <div className="olivia-conversation__controls">
            {showExpandToggle ? (
              <button type="button" onClick={layoutMode === "workspace-chat-expanded" ? collapseWorkspaceChat : expandWorkspaceChat}>
                {layoutMode === "workspace-chat-expanded" ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
                {layoutMode === "workspace-chat-expanded" ? "작업 크게" : "대화 크게"}
              </button>
            ) : null}
            {!isEmpty ? <button type="button" onClick={() => void startNewConversation()}><Plus size={13} /> 새 대화</button> : null}
            {onMinimize ? (
              <button type="button" onClick={onMinimize} aria-label="Olivia 대화 최소화"><Minus size={13} /></button>
            ) : null}
          </div>
      </header>

      {variant === "workspace" ? <OliviaChatContextBanner /> : null}

      <div className={`olivia-conversation__stage${showConversationGuide ? " has-guide" : ""}`}>
        {isHome || isMobile ? null : <OliviaConversationNavigator exchanges={exchanges} activeId={activeMessageId} onNavigate={scrollToMessage} />}
        <div className="olivia-conversation__main">
      <OliviaEngineBackground active={isStreaming} />
      <div ref={listRef} className="olivia-conversation__messages" aria-live="polite">
        {/* 로컬 캐시에 이미 메시지가 있으면(재방문) 그 메시지가 바로 그려지므로 로딩 문구를
            띄우지 않는다 — isHydrated로만 걸었더니 캐시된 메시지 위에 "불러오는 중…"이 잠깐
            겹쳐 떴다가, 서버 재확인이 끝나는 순간 그 문구만 사라지는 깜빡임이 있었다. */}
        {!isHydrated && messages.length === 0 ? <div className="olivia-conversation__empty">대화를 불러오는 중…</div> : null}
        {isHydrated && messages.length === 0 && !isHome ? (
          <div className="olivia-conversation__welcome">
            <span>{isMobile ? "OLIVIA" : "OLIVIA AGENT"}</span>
            <h1>무엇을 도와드릴까요?</h1><p>{isMobile ? "Olivia에게 업무를 지시하세요." : "업무 질문, 요약, 계획, 문서 작성까지 무엇이든 물어보세요."}</p>
            {/* home variant는 칩을 컴포저 "아래"로 옮긴다(레퍼런스 순서: 제목→입력창→칩) —
                다른 variant(drawer/workspace)는 기존 순서(제목→칩→입력창) 그대로 유지. */}
            {jpgTool ? null : <div className="olivia-conversation__suggestions">
              {suggestions.map((prompt) => (
                <button key={prompt} type="button" onClick={() => useSuggestion(prompt)}>{prompt}</button>
              ))}
            </div>}
          </div>
        ) : null}
        {messages.map((message, messageIndex) => {
          const ask = message.blocks.find((block) => block.type === "home_ask");
          if (ask && isHomeAskHidden(ask)) return nasLine && message.id === noticeAnchor ? <Fragment key={`${message.id}:${messageIndex}`}>{nasLine}</Fragment> : null;
          const dateLabel = isMobile ? chatDateLabel(message.createdAt, messages.slice(0, messageIndex).findLast((item) => item.createdAt)?.createdAt) : "";
          return (
            <Fragment key={`${message.id}:${messageIndex}`}>
              {dateLabel ? <p className="olivia-chat-date"><span>{dateLabel}</span></p> : null}
              <article
                ref={(element) => { if (element) messageRefs.current.set(message.id, element); else messageRefs.current.delete(message.id); }}
                data-message-id={message.id}
                className={`olivia-message is-${message.role}`}
              >
                {message.role === "assistant" && (!ask || ask.state === "pending") ? <span className="olivia-message__avatar" aria-hidden={isDesktopHome || undefined}>{isDesktopHome ? "O" : <OliviaIcon size={12} />}</span> : null}
                <div className={ask ? "olivia-message__ask" : "olivia-message__body"}>
                  {message.channel && message.channel !== "web" ? (
                    <span className="olivia-message__channel">{message.channel === "telegram" ? "Telegram" : message.channel}</span>
                  ) : null}
                  {message.blocks.map((block, index) => {
                    if (block.type === "text") return <MarkdownText key={index} text={message.role === "user" ? bridgeChoiceLabel(block.text, messages) : block.text} isUser={message.role === "user"} />;
                    if (block.type === "status") return <div key={index} className="olivia-message__status">{block.text}</div>;
                    if (block.type === "bridge_photo_choices") {
                      const cardState = bridgeChoiceCardState(block.choices, messages.slice(messageIndex + 1));
                      return cardState !== "pending" ? <div key={index} className="olivia-message__status" role="status">{cardState}</div>
                        : <div key={index} className="olivia-approval-card__actions">
                          {block.choices.map((choice) => <button key={choice.value} type="button" title={choice.label}
                            disabled={isSending} onClick={() => void sendMessage(choice.value)}>{choice.label}</button>)}
                        </div>;
                    }
                    if (block.type === "calendar_time_choices") {
                      const reply = messages.slice(messageIndex + 1).find(({ role }) => role === "user");
                      const picked = reply && block.choices.find(({ value }) => value === messageText(reply).trim());
                      return reply ? <div key={index} className="olivia-message__status" role="status">{picked ? `${picked.label} 선택함` : "새 말로 답함"}</div>
                        : <div key={index} className="olivia-approval-card__actions is-equal">
                          {block.choices.map((choice) => <button key={choice.value} type="button" disabled={isSending} onClick={() => void sendMessage(choice.value)}>{choice.label}</button>)}
                        </div>;
                    }
                    if (block.type === "bridge_photo_job") return <OliviaBridgePhotoProgress key={index} job={block.job} canContinue={!isSending} card={isMobile}
                      onContinue={(message) => void sendMessage(message)} />;
                    if (block.type === "progress") return <ProgressTimeline key={index} steps={block.steps} />;
                    if (block.type === "resource_card") return isMobile ? <button key={index} type="button" className="olivia-resource-card olivia-resource-card--mobile" onClick={() => window.dispatchEvent(new CustomEvent("olivia-mobile-open-resource", { detail: block }))}><strong>{block.title || (block.resourceType === "quote" ? "견적서" : block.resourceType === "contract" ? "계약서" : "문서")}</strong><span>{block.summary || "미리보기"}</span><b>미리보기</b></button> : <button key={index} type="button" className="olivia-resource-card olivia-resource-card--desktop" onClick={() => openDesktopResource(block)} disabled={!(["quote", "contract", "storyboard", "conti"].includes(block.resourceType))}><strong>{block.title || block.resourceType}</strong><span>{block.summary || "문서 열기"}</span></button>;
                    if (block.type === "error") return <div key={index} className="olivia-message__error">{block.message}<button type="button" onClick={() => void retryLast()}>다시 시도</button></div>;
                    if (block.type === "approval") return <div key={index} className="olivia-approval-card">
                      <strong>{block.state === "approved" ? "처리했어요" : block.state === "cancelled" ? "취소했어요" : block.state === "error" ? "처리하지 못했어요" : block.state === "replaced" ? "대체됨" : block.toolName === "apply_quote_create" ? "이렇게 견적서를 만들까요?" : "확인이 필요해요"}</strong>
                      <span className="olivia-approval-card__summary">{block.summary}</span>
                      {block.toolName === "apply_quote_create" && (!block.state || block.state === "pending") ? <small className="olivia-approval-card__hint">맞으면 [만들기]를 누르세요. 고칠 내용은 채팅에 말하면 다시 읽어요. (예: 촬영일 26일, 잔금 30%)</small> : null}
                      {(!block.state || block.state === "pending") ? <div className="olivia-approval-card__actions">
                        <button type="button" disabled={processingApprovalIds.has(block.approvalId)} onClick={() => {
                          if (processingApprovalIds.has(block.approvalId)) return;
                          setProcessingApprovalIds((current) => new Set(current).add(block.approvalId));
                          void approveAction(block.approvalId, block.toolName, block.toolInput).finally(() => setProcessingApprovalIds((current) => {
                            const next = new Set(current); next.delete(block.approvalId); return next;
                          }));
                        }}>{processingApprovalIds.has(block.approvalId) ? "처리 중…" : block.confirmLabel}</button>
                        <button type="button" disabled={processingApprovalIds.has(block.approvalId)} onClick={() => {
                          if (processingApprovalIds.has(block.approvalId)) return;
                          setProcessingApprovalIds((current) => new Set(current).add(block.approvalId));
                          void cancelApproval(block.approvalId).finally(() => setProcessingApprovalIds((current) => {
                            const next = new Set(current); next.delete(block.approvalId); return next;
                          }));
                        }}>취소</button>
                      </div> : null}
                    </div>;
                    if (block.type === "shoot_confirm") return <div key={index} className="olivia-approval-card">
                      <strong>
                        {block.state === "confirmed" ? "다음 단계로 넘겼어요" : block.state === "snoozed" ? "알겠어요, 나중에 다시 물어볼게요" : block.state === "error" ? "처리하지 못했어요" : "촬영 확인이 필요해요"}
                      </strong>
                      <span>{block.clientName} 촬영 예정일({block.shootDate})이 지났어요. 어제(또는 그 이전) {block.clientName} 촬영하셨나요?</span>
                      {(!block.state || block.state === "pending") ? <div className="olivia-approval-card__actions">
                        <button type="button" onClick={() => void confirmShootConfirmation(block.insightId)}>네, 다음 단계로</button>
                        <button type="button" onClick={() => void snoozeShootConfirmation(block.insightId)}>아직이에요</button>
                      </div> : null}
                    </div>;
                    if (block.type === "home_ask") return <OliviaHomeAskCard key={index} block={block} mobile={isMobile} />;
                    if (block.type === "client_task") {
                      const definition = getInlineTool(block.task);
                      if (!definition) return null;
                      const InlineToolComponent = definition.component;
                      return <InlineToolComponent key={index} flowId={block.flowId} />;
                    }
                    return null;
                  })}
                  <OliviaChatMessageAttachments attachments={message.attachments} />
                  {message.status === "streaming" && !messageText(message) ? <span className="olivia-typing"><i /><i /><i /></span> : null}
                  {message.role === "assistant" && message.fallbackReason ? (
                    <FallbackBadge reason={message.fallbackReason} verifiedWorkSummary={message.verifiedWorkSummary} />
                  ) : null}
                </div>
              </article>
              {nasLine && message.id === noticeAnchor ? nasLine : null}
            </Fragment>
          );
        })}
        {isEmpty ? nasLine : null}
        {agentStatus && isStreaming ? <div className="olivia-agent-status"><span />{agentStatus}</div> : null}
      </div>

      {showJumpToBottom ? (
        <button type="button" className="olivia-jump-to-bottom" onClick={() => scrollToBottom()}>
          새 메시지 ↓
        </button>
      ) : null}

      {activeDockId === "desktop-panel" && (!isEmpty || jpgTool) ? (
        <div className="olivia-conversation__suggestions olivia-conversation__suggestions--desktop-panel">
          {suggestions.slice(0, 3).map((prompt) => (
            <button key={prompt} type="button" onClick={() => useSuggestion(prompt)}>{prompt}</button>
          ))}
        </div>
      ) : null}

      <div className={`olivia-composer-shell${isMobile ? " olivia-composer-shell--mobile" : ""}`}>
        {hermes === "offline" ? <div className="olivia-hermes-notice" role="status">Hermes 꺼짐 — 기본 규칙으로 동작 중</div> : null}
        {isMobile ? <>
          <input ref={fileInputRef} type="file" hidden multiple accept="image/jpeg,image/png,image/gif,image/webp,application/pdf,text/plain,text/csv,.xls,.xlsx,.doc,.docx,.ppt,.pptx,.zip" onChange={(event) => { addAttachments(Array.from(event.target.files || [])); event.target.value = ""; }} />
          <OliviaChatAttachmentTray items={pendingAttachments} onRemove={removeAttachment} onRetry={(localId) => { const item = pendingAttachments.find((candidate) => candidate.localId === localId); if (item) void uploadAttachment(localId, item.file); }} />
          {attachmentError ? <div className="olivia-chat-attachment-error">{attachmentError}</div> : null}
        </> : null}
        <div className={isMobile ? "olivia-mobile-composer-row" : undefined}>
        {isMobile ? <button type="button" className="olivia-chat-attach-button" aria-label="사진 또는 파일 첨부" onClick={() => fileInputRef.current?.click()} disabled={pendingAttachments.length >= OLIVIA_ATTACHMENT_MAX_FILES}><Plus size={19} /></button> : null}
        <div className="olivia-composer">
          <textarea
            ref={textareaRef}
            value={input}
            rows={1}
            aria-label={isDesktopHome || isMobile ? "올리비아에게 말하기" : undefined}
            placeholder={dictation.listening ? "듣고 있어요. 말씀하세요…" : isDesktopHome ? "올리비아에게 말하기 — “글래드 RAW 매칭 해줘”, “내일 일정 알려줘”" : isMobile ? "올리비아에게 말하기" : isHome ? "무엇을 도와드릴까요?" : "Olivia에게 무엇이든 말해보세요…"}
            onChange={(event) => onInput(event.target.value)}
            onFocus={() => { if (blurTimerRef.current) clearTimeout(blurTimerRef.current); setChatFocused(true); }}
            onBlur={() => { blurTimerRef.current = setTimeout(() => setChatFocused(false), 450); }}
            onCompositionStart={() => { isComposingRef.current = true; }}
            onCompositionEnd={() => { isComposingRef.current = false; }}
            onKeyDown={(event) => {
              // 모바일은 Enter를 줄바꿈으로 쓴다. 전송은 화면의 화살표 버튼에서만 한다.
              if (isMobile) return;
              if (event.key !== "Enter" || event.shiftKey) return;
              // 한글 조합 중 Enter는 글자 확정용일 수 있다 — 이때 보내면 마지막 글자가 입력창에 남는다.
              if (isComposingRef.current || event.nativeEvent.isComposing) return;
              event.preventDefault();
              submit();
            }}
          />
          {isDesktopHome ? (
            <button type="button" className="is-voice" aria-pressed={dictation.listening} disabled={!dictation.supported}
              aria-label={dictation.listening ? "음성 입력 멈추기" : "음성으로 말하기"}
              title={dictation.supported ? undefined : "이 브라우저는 음성 입력을 지원하지 않아요. Chrome에서 쓸 수 있어요."}
              onClick={() => dictation.listening ? dictation.stop() : dictation.start(input)}><Mic size={18} aria-hidden="true" /></button>
          ) : null}
          <button
            type="button"
            className={isStreaming ? "is-stop" : "is-send"}
            aria-label={isStreaming ? "응답 중지" : "전송"}
            onClick={isStreaming ? stopResponse : submit}
            disabled={!isStreaming && !input.trim() && !pendingAttachments.some((item) => item.status === "ready")}
          >
            {isDesktopHome ? isStreaming ? "중지" : "보내기" : isStreaming ? <Square size={13} fill="currentColor" /> : <ArrowUp size={16} />}
          </button>
        </div>
        {isMobile ? <button type="button" className="olivia-mobile-mic" aria-pressed={dictation.listening}
          aria-label={dictation.listening ? "음성 입력 멈추기" : "말로 입력하기"}
          onClick={() => {
            if (!dictation.supported) { setMicHint(true); textareaRef.current?.focus(); }
            else if (dictation.listening) dictation.stop();
            else dictation.start(input);
          }}><Mic size={23} aria-hidden="true" /></button> : null}
        </div>
        {isMobile && micHint && !dictation.error ? <p className="olivia-composer-note" role="alert">이 브라우저는 음성 입력을 지원하지 않아요. 키보드의 마이크로 말해 주세요.</p> : null}
        {(isDesktopHome || isMobile) && dictation.error ? <p className="olivia-composer-note" role="alert">{dictation.error}</p> : null}
      </div>
      {isHome && (isEmpty || activeDockId === "desktop-home") ? (
        <div className="olivia-conversation__suggestions olivia-conversation__suggestions--below-composer">
          {activeDockId === "desktop-home" ? DESKTOP_HOME_SUGGESTIONS.map((prompt) => (
            <button key={prompt} type="button" disabled={isSending} onClick={() => void sendMessage(prompt)}>{prompt}</button>
          )) : <>
            <button type="button" onClick={() => prefillHomePrompt("업무 요청: ")}><Paperclip size={15} strokeWidth={1.7} /> 업무 요청</button>
            <button type="button" onClick={() => prefillHomePrompt("정보 검색: ")}><Search size={15} strokeWidth={1.7} /> 정보 검색</button>
          </>}
        </div>
      ) : null}
        </div>
        {showConversationGuide ? <OliviaConversationGuide exchanges={exchanges} activeId={activeMessageId} selectedId={selectedGuideId} onNavigate={scrollToMessage} onSelect={setSelectedGuideId} mobile={isMobile} /> : null}
      </div>
    </section>
  );
}
