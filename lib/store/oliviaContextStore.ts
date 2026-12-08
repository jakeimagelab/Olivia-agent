import { create } from "zustand";
import { currentOpenPhotoTool, useOpenPhotoTools } from "@/lib/photo-bridge/openPhotoTool";
import { useOliviaDesktopStore } from "./useOliviaDesktopStore";
import type { OliviaBridgeSelectionContext } from "@/lib/photo-bridge/sharedSelection";
import { deriveAlias } from "@/lib/olivia/intelligence/aliasResolver";
import { useWorkspaceStore } from "@/lib/store/workspaceStore";

export type OliviaRecentAction = {
  type: string;
  at: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
};

// 코드 요청서 — Olivia Chat Intelligence Core(2026-08-17). "히어" 같은 축약 별칭, "그거"/
// "아까 거" 같은 지시어를 풀려면 "최근 대화에서 뭘 다뤘는지"가 필요한데, 이 스토어는 원래
// "지금 화면에서 뭘 보고 있는지"만 담당했다 — 두 개를 별도 진실 공급원으로 쪼개면 어긋나기
// 쉬워서, 기존 클라이언트/프로젝트/리소스/선택 setter들이 호출되는 지점 그대로에 최근 언급
// 기록을 얹는다(신규 호출 지점을 늘리지 않음).
export type ConversationEntity = {
  type: string; // client | project | quote | contract | conti | conti-shot | schedule | gallery | file 등
  id: string;
  name?: string;
  lastMentionedAt: string;
};

export type EntityAlias = { type: string; id: string; name: string };

export type OliviaContextLink = {
  clientId?: string;
  clientName?: string;
  clientSelectedAt?: string;
  clientSource?: "screen" | "conversation" | "explicit";
  projectId?: string;
  projectName?: string;
};

export type OliviaPageMode = "create" | "edit" | "view" | "list";

export type OliviaPageContext = {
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
};

/**
 * 채팅 상단의 대상과 작업 연결을 함께 해제한다.
 *
 * 대상은 Olivia context store, 현재 작업은 workspace store가 각각 소유한다. 둘 중 하나만
 * 비우면 배너와 다음 요청의 실행 대상이 갈라지므로, 창 닫기·대상 해제·새 대화는 모두 이
 * 함수만 사용한다.
 */
export function clearOliviaChatContextLink(): void {
  useOliviaContextStore.getState().clearWindowLink();
  useWorkspaceStore.getState().closeWorkspace();
}

export type OliviaContextState = {
  // Context Store는 사용자가 지금 보고 있는 위치를 나타낸다. 실제 workflow 단계, 완료 여부,
  // 연결된 문서의 존재 여부는 lib/core/readModels/projectSnapshot.ts의 Core Snapshot이 소유한다.
  // activeProjectId는 Project Runtime canonical identity인 workflow_runs.id다.
  activeClientId?: string;
  activeClientName?: string;
  activeClientSelectedAt?: string;
  activeClientSource?: "screen" | "conversation" | "explicit";
  activeProjectId?: string;
  activeProjectName?: string;
  activeWorkspace?: string;
  bridgeSelection?: OliviaBridgeSelectionContext;
  activeResourceId?: string;
  selectedEntityId?: string;
  selectedEntityType?: string;
  selectedScheduleId?: string;
  recentActions: OliviaRecentAction[];
  recentEntities: ConversationEntity[];
  aliases: Record<string, EntityAlias>;
  revision: number;
  lastAction?: string;
  // "그거 다시 해줘"처럼 마지막으로 실행된 도구를 참조하는 팔로우업을 풀기 위한 필드 —
  // lastAction(자유 텍스트 UI 액션 라벨)과 달리 실제로 호출된 tool 이름/그 도구가 나타내는
  // 의도를 담는다. tool_result 이벤트를 받는 지점(useOliviaConversationStore)에서만 채운다.
  lastTool?: string;
  lastIntent?: string;
  // 통합 문서 검색/열람(search_documents, open_document)이 성공하면 채워지는, "지금 채팅이 보고
  // 있는 문서" — "여기에 6명 추가해줘"처럼 문서를 다시 지칭하지 않는 후속 요청을 풀 때 쓴다.
  currentDocumentId?: string;
  currentDocumentType?: string;
  currentDocumentTitle?: string;
  // 견적 Chat-native Workflow(PHASE 2) — 지금 열려 있는 문서(견적서 등)의 실시간 합계/미저장
  // 편집 여부. LLM이 총액을 스스로 계산해서 말하지 않고 이 값을 그대로 전달하게 하기 위함
  // (스펙 §21). QuoteBuilder.tsx가 finalAmount/dirtyFields가 바뀔 때마다 갱신한다.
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

  setClient: (id?: string, name?: string, source?: "screen" | "conversation" | "explicit") => void;
  setProject: (id?: string, name?: string) => void;
  setWorkspace: (workspace?: string, resourceId?: string) => void;
  setResource: (resourceId?: string) => void;
  setBridgeSelection: (selection?: OliviaBridgeSelectionContext) => void;
  setSelection: (type?: string, id?: string) => void;
  setSelectedEntity: (id?: string, type?: string) => void;
  setSelectedSchedule: (id?: string) => void;
  pushRecentAction: (action: OliviaRecentAction | string) => void;
  recordAction: (action: string) => void;
  rememberEntity: (entity: Omit<ConversationEntity, "lastMentionedAt">) => void;
  setAlias: (alias: string, ref: EntityAlias) => void;
  setLastToolIntent: (tool?: string, intent?: string) => void;
  setContextLink: (link: OliviaContextLink) => void;
  setCurrentDocument: (id?: string, type?: string, title?: string, link?: OliviaContextLink) => void;
  setCurrentDocumentTotal: (total?: number, dirty?: boolean) => void;
  setPageContext: (context: OliviaPageContext) => void;
  setSelectedRow: (id?: string) => void;
  setSelectedScene: (id?: string) => void;
  clearPageContext: () => void;
  clearSelection: () => void;
  /** 창을 닫았을 때의 연결 해제. 채팅 기록은 남기되, 다음 요청에 쓸 대상 캐시는 비운다. */
  clearWindowLink: () => void;
  clearClientTarget: () => void;
  clearContext: () => void;
};

function normalizeAction(action: OliviaRecentAction | string): OliviaRecentAction {
  return typeof action === "string"
    ? { type: action, at: new Date().toISOString() }
    : { ...action, at: action.at || new Date().toISOString() };
}

function rememberEntityIn(recentEntities: ConversationEntity[], entity: Omit<ConversationEntity, "lastMentionedAt">): ConversationEntity[] {
  if (!entity.id) return recentEntities;
  const withoutDuplicate = recentEntities.filter((e) => !(e.type === entity.type && e.id === entity.id));
  return [...withoutDuplicate, { ...entity, lastMentionedAt: new Date().toISOString() }].slice(-10);
}

export const useOliviaContextStore = create<OliviaContextState>((set) => ({
  recentActions: [],
  recentEntities: [],
  aliases: {},
  revision: 0,

  setClient: (id, name, source = "screen") => set((state) => {
    if (state.activeClientId === id && state.activeClientName === name) return state;
    const alias = name ? deriveAlias(name) : null;
    return {
      activeClientId: id,
      activeClientName: name,
      activeClientSelectedAt: id || name ? new Date().toISOString() : undefined,
      activeClientSource: id || name ? source : undefined,
      lastAction: "setClient",
      revision: state.revision + 1,
      recentEntities: id ? rememberEntityIn(state.recentEntities, { type: "client", id, name }) : state.recentEntities,
      aliases: alias && id && name ? { ...state.aliases, [alias]: { type: "client", id, name } } : state.aliases,
    };
  }),
  setProject: (id, name) => set((state) => {
    if (state.activeProjectId === id && state.activeProjectName === name) return state;
    return {
      activeProjectId: id,
      activeProjectName: name,
      lastAction: "setProject",
      revision: state.revision + 1,
      recentEntities: id ? rememberEntityIn(state.recentEntities, { type: "project", id, name }) : state.recentEntities,
    };
  }),
  setWorkspace: (workspace, resourceId) => set((state) => {
    const contextChanged = workspace !== state.activeWorkspace || resourceId !== state.activeResourceId;
    if (!contextChanged) return state;
    return {
      activeWorkspace: workspace,
      activeResourceId: resourceId,
      selectedEntityId: contextChanged ? undefined : state.selectedEntityId,
      selectedEntityType: contextChanged ? undefined : state.selectedEntityType,
      selectedScheduleId: contextChanged ? undefined : state.selectedScheduleId,
      selectedRowId: contextChanged ? undefined : state.selectedRowId,
      selectedSceneId: contextChanged ? undefined : state.selectedSceneId,
      pageMode: contextChanged ? undefined : state.pageMode,
      capabilities: contextChanged ? undefined : state.capabilities,
      documentStatus: contextChanged ? undefined : state.documentStatus,
      brand: contextChanged ? undefined : state.brand,
      canEdit: contextChanged ? undefined : state.canEdit,
      canComplete: contextChanged ? undefined : state.canComplete,
      canPublish: contextChanged ? undefined : state.canPublish,
      canFinalize: contextChanged ? undefined : state.canFinalize,
      currentDocumentId: contextChanged ? undefined : state.currentDocumentId,
      currentDocumentType: contextChanged ? undefined : state.currentDocumentType,
      currentDocumentTitle: contextChanged ? undefined : state.currentDocumentTitle,
      currentDocumentTotal: contextChanged ? undefined : state.currentDocumentTotal,
      currentDocumentDirty: contextChanged ? undefined : state.currentDocumentDirty,
      lastAction: "setWorkspace",
      revision: state.revision + 1,
      recentEntities: workspace && resourceId
        ? rememberEntityIn(state.recentEntities, { type: workspace, id: resourceId })
        : state.recentEntities,
    };
  }),
  setBridgeSelection: (bridgeSelection) => set({ bridgeSelection }),
  setResource: (resourceId) => set((state) => {
    const resourceChanged = resourceId !== state.activeResourceId;
    if (!resourceChanged) return state;
    return {
      activeResourceId: resourceId,
      selectedRowId: resourceChanged ? undefined : state.selectedRowId,
      selectedSceneId: resourceChanged ? undefined : state.selectedSceneId,
      currentDocumentId: resourceChanged ? undefined : state.currentDocumentId,
      currentDocumentType: resourceChanged ? undefined : state.currentDocumentType,
      currentDocumentTitle: resourceChanged ? undefined : state.currentDocumentTitle,
      lastAction: "setResource",
      revision: state.revision + 1,
    };
  }),
  setSelection: (type, id) => set((state) => ({
    selectedEntityType: type,
    selectedEntityId: id,
    selectedRowId: type === "quote-item" ? id : undefined,
    selectedSceneId: type === "conti-shot" ? id : undefined,
    lastAction: "setSelection",
    revision: state.revision + 1,
    recentEntities: type && id ? rememberEntityIn(state.recentEntities, { type, id }) : state.recentEntities,
  })),
  setSelectedEntity: (id, type) => set((state) => ({
    selectedEntityType: type,
    selectedEntityId: id,
    selectedRowId: type === "quote-item" ? id : undefined,
    selectedSceneId: type === "conti-shot" ? id : undefined,
    lastAction: "setSelection",
    revision: state.revision + 1,
    recentEntities: type && id ? rememberEntityIn(state.recentEntities, { type, id }) : state.recentEntities,
  })),
  setSelectedSchedule: (id) => set((state) => ({
    selectedScheduleId: id,
    selectedRowId: undefined,
    selectedSceneId: undefined,
    selectedEntityType: id ? "schedule" : state.selectedEntityType,
    selectedEntityId: id || state.selectedEntityId,
    lastAction: "setSelectedSchedule",
    revision: state.revision + 1,
    recentEntities: id ? rememberEntityIn(state.recentEntities, { type: "schedule", id }) : state.recentEntities,
  })),
  pushRecentAction: (action) => set((state) => {
    const normalized = normalizeAction(action);
    return {
      recentActions: [...state.recentActions, normalized].slice(-8),
      lastAction: normalized.type,
      revision: state.revision + 1,
    };
  }),
  recordAction: (action) => set((state) => ({
    recentActions: [...state.recentActions, normalizeAction(action)].slice(-8),
    lastAction: action,
    revision: state.revision + 1,
  })),
  rememberEntity: (entity) => set((state) => ({
    recentEntities: rememberEntityIn(state.recentEntities, entity),
    revision: state.revision + 1,
  })),
  // 사용자가 "앞으로 이 병원은 히어라고 부를게"처럼 명시적으로 별칭을 지정할 때 쓴다(세션
  // 스코프 — 6절 지시대로 영구 저장은 이번 phase에 안 함, 새로고침/새 대화 시작 시 초기화).
  setAlias: (alias, ref) => set((state) => ({
    aliases: { ...state.aliases, [alias]: ref },
    revision: state.revision + 1,
  })),
  setLastToolIntent: (tool, intent) => set((state) => ({
    lastTool: tool,
    lastIntent: intent,
    revision: state.revision + 1,
  })),
  setContextLink: (link) => set((state) => {
    const nextClientId = Object.hasOwn(link, "clientId") ? link.clientId : state.activeClientId;
    const nextClientName = Object.hasOwn(link, "clientName") ? link.clientName : state.activeClientName;
    const nextProjectId = Object.hasOwn(link, "projectId") ? link.projectId : state.activeProjectId;
    const nextProjectName = Object.hasOwn(link, "projectName") ? link.projectName : state.activeProjectName;
    const clientChanged = nextClientId !== state.activeClientId || nextClientName !== state.activeClientName;
    const nextClientSelectedAt = (nextClientId || nextClientName)
      ? (link.clientSelectedAt || (clientChanged ? new Date().toISOString() : state.activeClientSelectedAt))
      : undefined;
    const nextClientSource = (nextClientId || nextClientName)
      ? (link.clientSource || (clientChanged ? "conversation" : state.activeClientSource))
      : undefined;
    if (
      !clientChanged
      && nextClientSelectedAt === state.activeClientSelectedAt
      && nextClientSource === state.activeClientSource
      && nextProjectId === state.activeProjectId
      && nextProjectName === state.activeProjectName
    ) return state;
    const alias = nextClientName ? deriveAlias(nextClientName) : null;
    let recentEntities = state.recentEntities;
    if (nextClientId) recentEntities = rememberEntityIn(recentEntities, { type: "client", id: nextClientId, name: nextClientName });
    if (nextProjectId) recentEntities = rememberEntityIn(recentEntities, { type: "project", id: nextProjectId, name: nextProjectName });
    return {
      activeClientId: nextClientId,
      activeClientName: nextClientName,
      activeClientSelectedAt: nextClientSelectedAt,
      activeClientSource: nextClientSource,
      activeProjectId: nextProjectId,
      activeProjectName: nextProjectName,
      aliases: alias && nextClientId && nextClientName
        ? { ...state.aliases, [alias]: { type: "client", id: nextClientId, name: nextClientName } }
        : state.aliases,
      recentEntities,
      lastAction: "setContextLink",
      revision: state.revision + 1,
    };
  }),
  setCurrentDocument: (id, type, title, link) => set((state) => {
    const documentChanged = id !== state.currentDocumentId || type !== state.currentDocumentType;
    const nextClientId = link && Object.hasOwn(link, "clientId") ? link.clientId : state.activeClientId;
    const nextClientName = link && Object.hasOwn(link, "clientName") ? link.clientName : state.activeClientName;
    const nextProjectId = link && Object.hasOwn(link, "projectId") ? link.projectId : state.activeProjectId;
    const nextProjectName = link && Object.hasOwn(link, "projectName") ? link.projectName : state.activeProjectName;
    const contextChanged = nextClientId !== state.activeClientId
      || nextClientName !== state.activeClientName
      || nextProjectId !== state.activeProjectId
      || nextProjectName !== state.activeProjectName;
    if (!documentChanged && title === state.currentDocumentTitle && !contextChanged) return state;
    const alias = nextClientName ? deriveAlias(nextClientName) : null;
    let recentEntities = state.recentEntities;
    if (nextClientId) recentEntities = rememberEntityIn(recentEntities, { type: "client", id: nextClientId, name: nextClientName });
    if (nextProjectId) recentEntities = rememberEntityIn(recentEntities, { type: "project", id: nextProjectId, name: nextProjectName });
    return {
      currentDocumentId: id,
      currentDocumentType: type,
      currentDocumentTitle: title,
      activeClientId: nextClientId,
      activeClientName: nextClientName,
      activeProjectId: nextProjectId,
      activeProjectName: nextProjectName,
      selectedRowId: documentChanged ? undefined : state.selectedRowId,
      selectedSceneId: documentChanged ? undefined : state.selectedSceneId,
      aliases: alias && nextClientId && nextClientName
        ? { ...state.aliases, [alias]: { type: "client", id: nextClientId, name: nextClientName } }
        : state.aliases,
      recentEntities,
      lastAction: "setCurrentDocument",
      revision: state.revision + 1,
    };
  }),
  // total/dirty만 갱신한다 — id/type/title(setCurrentDocument)과 호출 빈도가 다르다(견적
  // 편집 중엔 매번 바뀌지만 어떤 문서가 열려 있는지는 자주 안 바뀜).
  setCurrentDocumentTotal: (total, dirty) => set((state) => ({
    currentDocumentTotal: total,
    currentDocumentDirty: dirty,
    revision: state.revision + 1,
  })),
  setPageContext: (context) => set((state) => ({
    ...context,
    capabilities: context.capabilities ? [...context.capabilities] : context.capabilities,
    revision: state.revision + 1,
  })),
  setSelectedRow: (id) => set((state) => ({
    selectedRowId: id,
    revision: state.revision + 1,
  })),
  setSelectedScene: (id) => set((state) => ({
    selectedSceneId: id,
    selectedEntityType: id ? "conti-shot" : state.selectedEntityType,
    selectedEntityId: id || (state.selectedEntityType === "conti-shot" ? undefined : state.selectedEntityId),
    revision: state.revision + 1,
  })),
  clearPageContext: () => set((state) => ({
    pageMode: undefined,
    capabilities: undefined,
    selectedRowId: undefined,
    selectedSceneId: undefined,
    documentStatus: undefined,
    brand: undefined,
    canEdit: undefined,
    canComplete: undefined,
    canPublish: undefined,
    canFinalize: undefined,
    revision: state.revision + 1,
  })),
  clearSelection: () => set((state) => ({
    selectedEntityId: undefined,
    selectedEntityType: undefined,
    selectedScheduleId: undefined,
    selectedRowId: undefined,
    selectedSceneId: undefined,
    lastAction: "clearSelection",
    revision: state.revision + 1,
  })),
  clearWindowLink: () => set((state) => ({
    activeClientId: undefined,
    activeClientName: undefined,
    activeClientSelectedAt: undefined,
    activeClientSource: undefined,
    activeProjectId: undefined,
    activeProjectName: undefined,
    activeWorkspace: undefined,
    activeResourceId: undefined,
    selectedEntityId: undefined,
    selectedEntityType: undefined,
    selectedScheduleId: undefined,
    selectedRowId: undefined,
    selectedSceneId: undefined,
    pageMode: undefined,
    capabilities: undefined,
    documentStatus: undefined,
    brand: undefined,
    canEdit: undefined,
    canComplete: undefined,
    canPublish: undefined,
    canFinalize: undefined,
    currentDocumentId: undefined,
    currentDocumentType: undefined,
    currentDocumentTitle: undefined,
    currentDocumentTotal: undefined,
    currentDocumentDirty: undefined,
    // 대화 메시지 자체는 별도 저장소에 남는다. 다만 닫은 문서를 새 요청의 암묵적 대상으로
    // 다시 쓰지 않도록, 화면 연결에서 생긴 최근 대상/도구 캐시만 비운다.
    recentActions: [],
    recentEntities: [],
    aliases: {},
    lastTool: undefined,
    lastIntent: undefined,
    lastAction: "clearWindowLink",
    revision: state.revision + 1,
  })),
  // 수동 "대상 해제"와 창 닫기는 같은 의미여야 한다. 둘 중 하나만 약하게 지우면 상단 표시와
  // 실제 실행 대상이 다시 어긋난다.
  clearClientTarget: () => clearOliviaChatContextLink(),
  clearContext: () => set((state) => ({
    activeClientId: undefined,
    activeClientName: undefined,
    activeClientSelectedAt: undefined,
    activeClientSource: undefined,
    activeProjectId: undefined,
    activeProjectName: undefined,
    activeWorkspace: undefined,
    activeResourceId: undefined,
    selectedEntityId: undefined,
    selectedEntityType: undefined,
    selectedScheduleId: undefined,
    selectedRowId: undefined,
    selectedSceneId: undefined,
    pageMode: undefined,
    capabilities: undefined,
    documentStatus: undefined,
    brand: undefined,
    canEdit: undefined,
    canComplete: undefined,
    canPublish: undefined,
    canFinalize: undefined,
    currentDocumentId: undefined,
    currentDocumentType: undefined,
    currentDocumentTitle: undefined,
    currentDocumentTotal: undefined,
    currentDocumentDirty: undefined,
    recentActions: [],
    revision: state.revision + 1,
    lastAction: "clearContext",
  })),
}));

export function getOliviaContextSnapshot(pathname?: string) {
  const state = useOliviaContextStore.getState();
  return {
    pathname,
    activeClientId: state.activeClientId,
    activeClientName: state.activeClientName,
    activeClientSelectedAt: state.activeClientSelectedAt,
    activeClientSource: state.activeClientSource,
    activeProjectId: state.activeProjectId,
    activeProjectName: state.activeProjectName,
    activeWorkspace: state.activeWorkspace,
    photoTool: currentOpenPhotoTool(useOpenPhotoTools.getState().tools, useOliviaDesktopStore.getState().windows)?.context,
    bridgeSelection: state.bridgeSelection,
    activeResourceId: state.activeResourceId,
    selectedEntityType: state.selectedEntityType,
    selectedEntityId: state.selectedEntityId,
    selectedScheduleId: state.selectedScheduleId,
    recentActions: state.recentActions,
    recentEntities: state.recentEntities,
    aliases: state.aliases,
    revision: state.revision,
    lastTool: state.lastTool,
    lastIntent: state.lastIntent,
    currentDocumentId: state.currentDocumentId,
    currentDocumentType: state.currentDocumentType,
    currentDocumentTitle: state.currentDocumentTitle,
    currentDocumentTotal: state.currentDocumentTotal,
    currentDocumentDirty: state.currentDocumentDirty,
    pageMode: state.pageMode,
    capabilities: state.capabilities,
    selectedRowId: state.selectedRowId,
    selectedSceneId: state.selectedSceneId,
    documentStatus: state.documentStatus,
    brand: state.brand,
    canEdit: state.canEdit,
    canComplete: state.canComplete,
    canPublish: state.canPublish,
    canFinalize: state.canFinalize,
  };
}

export function buildOliviaPageContext(pathname?: string): string {
  const context = getOliviaContextSnapshot(pathname);
  const pageContext = {
    page: context.pathname || "home",
    client: context.activeClientId || context.activeClientName
      ? { id: context.activeClientId, name: context.activeClientName }
      : undefined,
    project: context.activeProjectId || context.activeProjectName
      ? { id: context.activeProjectId, name: context.activeProjectName }
      : undefined,
    workspace: context.activeWorkspace
      ? { type: context.activeWorkspace, resourceId: context.activeResourceId }
      : undefined,
    selection: context.selectedEntityType || context.selectedEntityId
      ? { type: context.selectedEntityType, id: context.selectedEntityId }
      : undefined,
    scheduleId: context.selectedScheduleId,
    pageMode: context.pageMode,
    capabilities: context.capabilities,
    selectedRowId: context.selectedRowId,
    selectedSceneId: context.selectedSceneId,
    documentStatus: context.documentStatus,
    brand: context.brand,
    canEdit: context.canEdit,
    canComplete: context.canComplete,
    canPublish: context.canPublish,
    canFinalize: context.canFinalize,
    recentActions: context.recentActions.slice(-4).map((action) => action.type),
    currentDocument: context.currentDocumentId
      ? {
          id: context.currentDocumentId,
          type: context.currentDocumentType,
          title: context.currentDocumentTitle,
          total: context.currentDocumentTotal,
          dirty: context.currentDocumentDirty,
        }
      : undefined,
  };
  return JSON.stringify(pageContext);
}
