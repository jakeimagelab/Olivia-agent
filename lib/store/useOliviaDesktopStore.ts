import { create } from "zustand";
import { resolveSnapBounds, type SnapMode } from "@/components/olivia-os/window/snapZones";
import { followDockedParent, type WindowDockLayout } from "@/components/olivia-os/window/windowDocking";
import { calculateWindowTileBounds } from "@/lib/olivia/desktop/windowTiling";
import { createWindowLaunchRequestId } from "@/lib/olivia/desktop/windowContext";
import { bridgePhotoToolWindowId } from "@/lib/photo-bridge/photoToolLink";
import { PHOTO_PROJECTS_LABEL } from "@/lib/person-select/types";
import { useBackgroundJobsStore } from "./useBackgroundJobsStore";

// OLIVIA OS Phase 0/1/2 — Desktop Shell의 Window Manager 상태. 기존 lib/store/*.ts 컨벤션(순수
// zustand 싱글턴, 하위 폴더 없음)을 그대로 따른다. 기존 lib/store/workspaceStore.ts(Olivia Chat
// 70/30 스플릿용 "Workspace" 개념)와는 완전히 별개 시스템이다 — 이름도 일부러 겹치지 않게
// "Desktop"/"Window"만 쓴다.
export type { SnapMode };

export type WindowContext = {
  /** 목록 화면은 none, 고객 작업은 client, 특정 문서는 document로 구분한다. */
  contextScope?: "none" | "client" | "document";
  /** 일반 새 작업, 고객을 지정한 새 작업, 정확한 문서 열기, 기존 작업 복귀를 구분한다. */
  launchIntent?: "new" | "client-new" | "document" | "resume";
  /** 같은 singleton 앱에 들어온 새 실행 요청을 편집기가 한 번만 처리하기 위한 식별자. */
  launchRequestId?: string;
  /** 고객/촬영 건 또는 문서 소유 관계를 서버 응답으로 확인했을 때만 true다. */
  targetVerified?: boolean;
  clientId?: string;
  clientName?: string;
  projectId?: string;
  projectName?: string;
  workflowRunId?: string;
  resourceId?: string;
  /** Exact quote used to seed a new contract. This is not an existing contract resourceId. */
  sourceQuoteId?: string;
  resourceType?: string;
  documentId?: string;
  documentType?: string;
  /** 사람이 읽는 문서 제목. 채팅 상단의 현재 창 표시도 이 값을 쓴다. */
  documentTitle?: string;
  /** Canonical route (including query) used to initialize native window adapters. */
  routeHref?: string;
  /** Feature-owned selected row, scene, file, schedule, or app card. */
  featureItemId?: string;
  bridgeSelection?: import("@/lib/photo-bridge/sharedSelection").OliviaBridgeSelectionContext;
};

export type OliviaWindowState = {
  id: string;
  appId: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  // Phase 1의 maximized:boolean을 snapMode로 통합했다 — maximize도 "전체 화면 프리셋"일 뿐
  // Snap Layout의 한 종류다(스펙 2-17). "none"이면 자유롭게 떠 있는 상태.
  snapMode: SnapMode;
  zIndex: number;
  context?: WindowContext;
  previousBounds?: { x: number; y: number; width: number; height: number };
  parentWindowId?: string;
};

// WindowLayer는 Top Bar 아래의 DesktopSurface 자체가 좌표 원점이다. Dock만 Surface 위에
// overlay되므로 drag/resize/snap이 공유하는 bottom safe area만 둔다.
export const DESKTOP_DOCK_SAFE_AREA = 96;
// 화면 밖으로 창이 완전히 사라지지 않게 — 헤더 일부는 항상 WindowLayer 안에 남긴다
// (useWindowInteractions.ts의 드래그 clamp와 동일한 값).
const MIN_VISIBLE_HEADER = 40;

const CASCADE_STEP = 24;
const CASCADE_START = 80;
const CASCADE_WRAP_AFTER = 6;
const Z_BASE = 100;
// 이 값을 넘으면 다음 bringToFront 호출 때 전체를 현재 순서대로 100번대로 재정규화한다 —
// "z-index 무한 증가 문제 방지"(스펙 1-11/2-28).
const Z_NORMALIZE_THRESHOLD = 10_000;
const FLOATING_MAX_WIDTH_RATIO = 0.84;
const FLOATING_MAX_HEIGHT_RATIO = 0.82;
const FLOATING_EDGE_GAP = 12;
const STORAGE_KEY = "olivia-os-desktop-state";

export type OpenAppInput = {
  appId: string;
  title: string;
  width: number;
  height: number;
  context?: WindowContext;
  placement?: "center" | "right";
};

type SnapBounds = { x: number; y: number; width: number; height: number };
export type TiledWindowSnapshot = Record<string, { x: number; y: number; width: number; height: number }>;

export function areWindowContextsEqual(left?: WindowContext, right?: WindowContext) {
  const leftContext = left ?? {};
  const rightContext = right ?? {};
  const keys = new Set([...Object.keys(leftContext), ...Object.keys(rightContext)] as Array<keyof WindowContext>);
  for (const key of keys) {
    if (leftContext[key] !== rightContext[key]) return false;
  }
  return true;
}

/** 목록 화면의 오염된 문맥은 지우되, 검증 가능한 견적 UUID가 있는 편집창은 그대로 복원한다. */
export function withoutPersistedDocumentTarget(context?: WindowContext): WindowContext | undefined {
  if (!context) return undefined;
  const safeContext = { ...context };
  const persistedQuoteId = safeContext.documentId ?? safeContext.resourceId;
  const restoresExactQuote = safeContext.documentType === "quote"
    && typeof persistedQuoteId === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(persistedQuoteId);
  const restoresVerifiedClientWork = safeContext.contextScope === "client"
    && safeContext.launchIntent === "client-new"
    && safeContext.targetVerified === true
    && Boolean(safeContext.clientId);
  if (restoresExactQuote) {
    // UUID만 복원하고 고객·촬영 건은 문서를 다시 조회한 결과로 채운다. 오래된 전역 고객값을
    // 신뢰하면 정확한 문서를 열기 전 잠깐이라도 다른 병원이 상단과 Olivia에 노출된다.
    safeContext.contextScope = "document";
    safeContext.launchIntent = "document";
    safeContext.targetVerified = false;
    const quoteId = persistedQuoteId;
    safeContext.routeHref = quoteId ? `/quote?resourceId=${encodeURIComponent(quoteId)}` : "/quote";
    delete safeContext.clientId;
    delete safeContext.clientName;
    delete safeContext.projectId;
    delete safeContext.projectName;
    delete safeContext.workflowRunId;
    delete safeContext.documentTitle;
    delete safeContext.sourceQuoteId;
  } else {
    delete safeContext.resourceId;
    delete safeContext.documentId;
  }
  if (!restoresExactQuote && ["quote", "contract", "conti"].includes(safeContext.documentType ?? "")) {
    // 계약서 새 작성용 견적 ID와 문서 URL도 결국 특정 문서를 가리킨다. 앱 종류는
    // appId/documentType으로 복원할 수 있으므로, 다음 세션에 문서 대상만 넘기지 않는다.
    delete safeContext.sourceQuoteId;
    delete safeContext.routeHref;
  }
  if (!restoresExactQuote && !restoresVerifiedClientWork) {
    safeContext.contextScope = "none";
    safeContext.launchIntent = "new";
    safeContext.targetVerified = false;
    delete safeContext.clientId;
    delete safeContext.clientName;
    delete safeContext.projectId;
    delete safeContext.projectName;
    delete safeContext.workflowRunId;
    delete safeContext.documentId;
    delete safeContext.documentType;
    delete safeContext.documentTitle;
  }
  return Object.keys(safeContext).length ? safeContext : undefined;
}

type OliviaDesktopState = {
  windows: Record<string, OliviaWindowState>;
  activeWindowId: string | null;
  openCount: number;
  nextZIndex: number;
  // 드래그 중 "지금 놓으면 어디로 스냅될지" 힌트 — 영속화 대상 아님, SnapZoneOverlay가 구독.
  dragHint: Exclude<SnapMode, "none"> | null;
  dockHint: { parentWindowId: string; bounds: SnapBounds } | null;
  // Show Desktop이 임시로 minimize한 창 id 목록 — 다시 누르면 정확히 이것만 복원한다(사용자가
  // 그 사이 개별적으로 최소화한 창까지 잘못 복원하지 않기 위해, 스펙 2-11).
  showDesktopStash: string[] | null;
  // 바둑판 정리 전 자유 배치. 의도적으로 영속화하지 않는다: 새 세션에서 과거 화면을
  // "되돌리기"로 복원하는 것은 현재 작업 영역과 충돌할 수 있다.
  tiledSnapshot: TiledWindowSnapshot | null;
  workspaceWidth: number;
  workspaceHeight: number;
  openApp: (input: OpenAppInput) => void;
  updateWindowContext: (id: string, context: WindowContext) => void;
  closeWindow: (id: string) => void;
  focusWindow: (id: string) => void;
  bringToFront: (id: string) => void;
  moveWindow: (id: string, x: number, y: number) => void;
  resizeWindow: (id: string, width: number, height: number) => void;
  minimizeWindow: (id: string) => void;
  restoreWindow: (id: string) => void;
  snapWindow: (id: string, mode: Exclude<SnapMode, "none">, bounds: SnapBounds) => void;
  unsnapWindow: (id: string) => void;
  setDragHint: (hint: Exclude<SnapMode, "none"> | null) => void;
  setDockHint: (hint: { parentWindowId: string; bounds: SnapBounds } | null) => void;
  dockWindow: (childId: string, parentId: string, layout: WindowDockLayout) => void;
  undockWindow: (childId: string) => void;
  toggleShowDesktop: () => void;
  tileWindows: () => void;
  untileWindows: () => void;
  setWorkspaceSize: (width: number, height: number) => void;
  reconcileWorkspace: (width: number, height: number) => void;
};

export const useOliviaDesktopStore = create<OliviaDesktopState>((set, get) => ({
  windows: {},
  activeWindowId: null,
  openCount: 0,
  nextZIndex: Z_BASE,
  dragHint: null,
  dockHint: null,
  showDesktopStash: null,
  tiledSnapshot: null,
  workspaceWidth: 0,
  workspaceHeight: 0,

  // 일반 앱은 앱 ID를 쓰고, Bridge 도구는 작업마다 독립된 창 ID를 쓴다.
  openApp: (input) => {
    const route = input.context?.routeHref;
    const toolWindowId = input.appId === "photo-workspace" && route ? bridgePhotoToolWindowId(route) : undefined;
    const id = toolWindowId ?? input.appId;
    const context = toolWindowId && input.context
      ? { ...input.context, launchRequestId: input.context.launchRequestId ?? createWindowLaunchRequestId() }
      : input.context;
    const existing = get().windows[id];
    if (existing) {
      const running = toolWindowId && useBackgroundJobsStore.getState().jobs[id]?.status === "running";
      if (context && !running) {
        set((state) => ({ windows: { ...state.windows, [existing.id]: { ...state.windows[existing.id], title: input.title, context } } }));
      }
      if (existing.minimized) get().restoreWindow(existing.id);
      else get().focusWindow(existing.id);
      return;
    }
    const { openCount, workspaceWidth, workspaceHeight } = get();
    const slot = openCount % CASCADE_WRAP_AFTER;
    const usableHeight = Math.max(320, workspaceHeight - DESKTOP_DOCK_SAFE_AREA);
    const maxWidth = workspaceWidth > 0 ? workspaceWidth * FLOATING_MAX_WIDTH_RATIO : input.width;
    const maxHeight = workspaceHeight > 0 ? usableHeight * FLOATING_MAX_HEIGHT_RATIO : input.height;
    const width = Math.max(320, Math.min(input.width, maxWidth));
    const height = Math.max(240, Math.min(input.height, maxHeight));
    // Visual Polish Pass §8 — 좌상단 모서리에서부터 누적으로 흩어지면 반대편에 넓은 빈 공간이
    // 남아 허전해 보인다. 화면 중앙을 기준으로 slot별로 좌우/상하로 살짝만 벌어지게 해서
    // 여러 창이 항상 중앙 근처에 모이게 한다(중앙 대비 오프셋, 절대 좌표 아님).
    const centerOffset = (slot - (CASCADE_WRAP_AFTER - 1) / 2) * CASCADE_STEP;
    const desiredX = input.placement === "right" && workspaceWidth > 0
      ? workspaceWidth - width - 24
      : workspaceWidth > 0 ? (workspaceWidth - width) / 2 + centerOffset : CASCADE_START + slot * CASCADE_STEP;
    const desiredY = input.placement === "right" && workspaceHeight > 0
      ? 24
      : workspaceHeight > 0 ? (usableHeight - height) / 2 + centerOffset : CASCADE_START + slot * CASCADE_STEP;
    const x = workspaceWidth > 0
      ? Math.max(FLOATING_EDGE_GAP, Math.min(desiredX, workspaceWidth - width - FLOATING_EDGE_GAP))
      : desiredX;
    const y = workspaceHeight > 0
      ? Math.max(FLOATING_EDGE_GAP, Math.min(desiredY, usableHeight - height - FLOATING_EDGE_GAP))
      : desiredY;
    const zIndex = get().nextZIndex + 1;
    const win: OliviaWindowState = {
      id, appId: input.appId, title: input.title,
      x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height),
      minimized: false, snapMode: "none", zIndex, context: context ?? { contextScope: "none" },
    };
    set((state) => ({
      windows: { ...state.windows, [win.id]: win },
      activeWindowId: win.id,
      openCount: state.openCount + 1,
      nextZIndex: zIndex,
      tiledSnapshot: null,
    }));
  },

  updateWindowContext: (id, context) => set((state) => {
    const win = state.windows[id];
    if (!win) return state;
    if (areWindowContextsEqual(win.context, context)) return state;
    return { windows: { ...state.windows, [id]: { ...win, context } } };
  }),

  closeWindow: (id) => set((state) => {
    const rest = { ...state.windows };
    delete rest[id];
    for (const [windowId, win] of Object.entries(rest)) {
      if (win.parentWindowId === id) rest[windowId] = { ...win, parentWindowId: undefined };
    }
    return {
      windows: rest,
      activeWindowId: state.activeWindowId === id ? null : state.activeWindowId,
      tiledSnapshot: null,
    };
  }),

  bringToFront: (id) => set((state) => {
    if (!state.windows[id]) return state;
    let windows = state.windows;
    let nextZIndex = state.nextZIndex;
    if (nextZIndex > Z_NORMALIZE_THRESHOLD) {
      const ordered = Object.values(windows).sort((a, b) => a.zIndex - b.zIndex);
      const normalized = { ...windows };
      ordered.forEach((win, index) => { normalized[win.id] = { ...win, zIndex: Z_BASE + index }; });
      windows = normalized;
      nextZIndex = Z_BASE + ordered.length;
    }
    const zIndex = nextZIndex + 1;
    return { windows: { ...windows, [id]: { ...windows[id], zIndex } }, nextZIndex: zIndex };
  }),

  focusWindow: (id) => {
    get().bringToFront(id);
    set({ activeWindowId: id });
  },

  moveWindow: (id, x, y) => set((state) => {
    const win = state.windows[id];
    if (!win) return state;
    const windows = { ...state.windows, [id]: { ...win, x, y } };
    const child = Object.values(state.windows).find((candidate) => candidate.parentWindowId === id);
    if (child) windows[child.id] = { ...child, x: child.x + (x - win.x), y: child.y + (y - win.y) };
    return { windows, tiledSnapshot: null };
  }),

  resizeWindow: (id, width, height) => set((state) => {
    const win = state.windows[id];
    if (!win) return state;
    const nextParent = { ...win, width, height };
    const windows = { ...state.windows, [id]: nextParent };
    const child = Object.values(state.windows).find((candidate) => candidate.parentWindowId === id);
    if (child) windows[child.id] = { ...child, ...followDockedParent(nextParent, child) };
    return { windows, tiledSnapshot: null };
  }),

  minimizeWindow: (id) => set((state) => {
    const win = state.windows[id];
    if (!win) return state;
    const windows = { ...state.windows, [id]: { ...win, minimized: true } };
    const child = Object.values(state.windows).find((candidate) => candidate.parentWindowId === id);
    if (child) windows[child.id] = { ...child, minimized: true };
    return {
      windows,
      activeWindowId: state.activeWindowId === id ? null : state.activeWindowId,
    };
  }),

  restoreWindow: (id) => {
    set((state) => {
      const win = state.windows[id];
      if (!win) return state;
      const windows = { ...state.windows, [id]: { ...win, minimized: false } };
      const child = Object.values(state.windows).find((candidate) => candidate.parentWindowId === id);
      if (child) windows[child.id] = { ...child, minimized: false };
      return { windows };
    });
    get().focusWindow(id);
  },

  // maximize를 포함한 모든 Snap 프리셋의 공통 진입점(스펙 2-3~2-5, 2-17). 처음 스냅될 때만
  // 원래 floating 위치를 previousBounds에 저장한다 — 이미 스냅된 창을 다른 프리셋으로 바꿔도
  // "원래" 자유 위치를 잃지 않는다(스펙 2-18과 함께 동작).
  snapWindow: (id, mode, bounds) => set((state) => {
    const win = state.windows[id];
    if (!win) return state;
    const previousBounds = win.snapMode === "none"
      ? { x: win.x, y: win.y, width: win.width, height: win.height }
      : win.previousBounds;
    const nextParent = { ...win, ...bounds, snapMode: mode, previousBounds };
    const windows = { ...state.windows, [id]: nextParent };
    const child = Object.values(state.windows).find((candidate) => candidate.parentWindowId === id);
    if (child) windows[child.id] = { ...child, ...followDockedParent(nextParent, child) };
    return { windows, tiledSnapshot: null };
  }),

  unsnapWindow: (id) => set((state) => {
    const win = state.windows[id];
    if (!win || win.snapMode === "none" || !win.previousBounds) return state;
    const nextParent = { ...win, ...win.previousBounds, snapMode: "none" as const, previousBounds: undefined };
    const windows = { ...state.windows, [id]: nextParent };
    const child = Object.values(state.windows).find((candidate) => candidate.parentWindowId === id);
    if (child) windows[child.id] = { ...child, ...followDockedParent(nextParent, child) };
    return { windows, tiledSnapshot: null };
  }),

  setDragHint: (hint) => set({ dragHint: hint }),
  setDockHint: (hint) => set({ dockHint: hint }),

  dockWindow: (childId, parentId, layout) => set((state) => {
    const child = state.windows[childId];
    const parent = state.windows[parentId];
    if (!child || !parent || child.appId !== "olivia-chat" || parent.appId === "olivia-chat") return state;
    return {
      windows: {
        ...state.windows,
        [parentId]: { ...parent, ...layout.parent, snapMode: "none", previousBounds: undefined },
        [childId]: { ...child, ...layout.child, snapMode: "none", previousBounds: undefined, parentWindowId: parentId },
      },
      dockHint: null,
      dragHint: null,
      tiledSnapshot: null,
    };
  }),

  undockWindow: (childId) => set((state) => {
    const child = state.windows[childId];
    if (!child?.parentWindowId) return state;
    return {
      windows: { ...state.windows, [childId]: { ...child, parentWindowId: undefined } },
      dockHint: null,
      tiledSnapshot: null,
    };
  }),

  // 활성 앱에서 부르면 Home으로 이동하고, Home 상태에서 다른 OS 동작이 다시 부르면 직전 앱을
  // 복원한다. 외부 API 이름은 유지하되 stale stash가 활성 앱보다 먼저 복원되지 않게 한다.
  toggleShowDesktop: () => set((state) => {
    if (!state.activeWindowId && state.showDesktopStash) {
      const windows = { ...state.windows };
      for (const id of state.showDesktopStash) {
        if (windows[id]) windows[id] = { ...windows[id], minimized: false };
      }
      return { windows, showDesktopStash: null };
    }
    const idsToHide = Object.values(state.windows).filter((win) => !win.minimized).map((win) => win.id);
    if (idsToHide.length === 0) return state;
    const windows = { ...state.windows };
    for (const id of idsToHide) windows[id] = { ...windows[id], minimized: true };
    return { windows, showDesktopStash: idsToHide, activeWindowId: null };
  }),

  // The public move/resize actions intentionally clear tiledSnapshot, so tiling and
  // restoring update every window in one transaction. This prevents the layout
  // operation itself from being mistaken for a user's manual adjustment.
  tileWindows: () => {
    const targets = Object.values(get().windows)
      .filter((win) => !win.minimized)
      .sort((left, right) => left.zIndex - right.zIndex);
    if (targets.length === 0 || get().tiledSnapshot) return;

    const snapshot: TiledWindowSnapshot = Object.fromEntries(targets.map((win) => [win.id, {
      x: win.x,
      y: win.y,
      width: win.width,
      height: win.height,
    }]));

    // A snapped window's previousBounds must be discarded before it participates
    // in the grid. Calling the existing action keeps snap semantics centralized.
    targets.forEach((win) => get().unsnapWindow(win.id));

    const state = get();
    const usableWidth = Math.max(320, state.workspaceWidth);
    // DesktopSurface already starts below the top bar. Only the dock overlaps it.
    const usableHeight = Math.max(240, state.workspaceHeight - DESKTOP_DOCK_SAFE_AREA);
    const bounds = calculateWindowTileBounds(targets.length, usableWidth, usableHeight);
    set((current) => {
      const windows = { ...current.windows };
      targets.forEach((target, index) => {
        const currentWindow = windows[target.id];
        const nextBounds = bounds[index];
        if (!currentWindow || !nextBounds) return;
        windows[target.id] = {
          ...currentWindow,
          ...nextBounds,
          snapMode: "none",
          previousBounds: undefined,
        };
      });
      return { windows, tiledSnapshot: snapshot };
    });
  },

  untileWindows: () => set((state) => {
    if (!state.tiledSnapshot) return state;
    const windows = { ...state.windows };
    for (const [id, bounds] of Object.entries(state.tiledSnapshot)) {
      const win = windows[id];
      if (!win) continue;
      windows[id] = { ...win, ...bounds, snapMode: "none", previousBounds: undefined };
    }
    return { windows, tiledSnapshot: null };
  }),

  // DesktopSurface 크기가 바뀌어도(외부 모니터 해제, 맥북 화면 복귀 등) 창이 밖에 남지 않게
  // 한다. snap/maximize된 창은 저장된 픽셀을 못 믿고 새 WindowLayer 기준으로
  // 다시 계산하고, 떠 있는 창은 위치/크기만 clamp한다.
  setWorkspaceSize: (width, height) => get().reconcileWorkspace(width, height),

  reconcileWorkspace: (workspaceWidth, workspaceHeight) => set((state) => {
    const workspaceChanged = state.workspaceWidth !== workspaceWidth || state.workspaceHeight !== workspaceHeight;
    let changed = false;
    const windows = { ...state.windows };
    for (const [id, win] of Object.entries(windows)) {
      if (win.parentWindowId) continue;
      if (win.snapMode !== "none") {
        const bounds = resolveSnapBounds(win.snapMode, workspaceWidth, workspaceHeight, DESKTOP_DOCK_SAFE_AREA);
        windows[id] = { ...win, ...bounds };
        changed = true;
        continue;
      }
      const clampedWidth = Math.min(win.width, Math.max(320, workspaceWidth - 24));
      const clampedHeight = Math.min(win.height, Math.max(240, workspaceHeight - DESKTOP_DOCK_SAFE_AREA - 16));
      const clampedX = Math.max(-(clampedWidth - MIN_VISIBLE_HEADER), Math.min(workspaceWidth - MIN_VISIBLE_HEADER, win.x));
      const clampedY = Math.max(0, Math.min(workspaceHeight - MIN_VISIBLE_HEADER, win.y));
      if (clampedX !== win.x || clampedY !== win.y || clampedWidth !== win.width || clampedHeight !== win.height) {
        windows[id] = { ...win, x: clampedX, y: clampedY, width: clampedWidth, height: clampedHeight };
        changed = true;
      }
    }
    for (const [id, win] of Object.entries(windows)) {
      if (!win.parentWindowId) continue;
      const parent = windows[win.parentWindowId];
      if (!parent) {
        windows[id] = { ...win, parentWindowId: undefined };
        changed = true;
        continue;
      }
      windows[id] = { ...win, ...followDockedParent(parent, win) };
      changed = true;
    }
    if (!changed && !workspaceChanged) return state;
    return {
      ...(changed ? { windows } : {}),
      workspaceWidth,
      workspaceHeight,
      tiledSnapshot: workspaceChanged ? null : state.tiledSnapshot,
    };
  }),
}));

// ── Window Persistence (스펙 2-6~2-8, 2-37) ───────────────────────────────────────────────
// 이 repo의 다른 store는 zustand persist 미들웨어를 안 쓰므로(기존 관례) 여기서도 새 패턴을
// 들이지 않고 수동 localStorage read/write로 구현한다. FileSystemHandle/File/Blob/DOM
// 참조/ReactNode/함수는 OliviaWindowState 자체에 애초에 없으므로(각 앱의 내부 상태일 뿐) 직렬화
// 위험이 구조적으로 없다.
export const DESKTOP_STATE_VERSION = 6;
const MIGRATABLE_DESKTOP_STATE_VERSIONS = new Set([5, DESKTOP_STATE_VERSION]);
const MAX_RESTORED_WINDOWS = 20;

type PersistedWindow = {
  appId: string; title: string; x: number; y: number; width: number; height: number;
  minimized: boolean; snapMode: SnapMode; previousBounds?: SnapBounds; context?: WindowContext;
  parentWindowId?: string;
};
type PersistedState = { version: number; windows: PersistedWindow[]; activeAppId: string | null };

const LEGACY_WORKSPACE_WINDOWS: Readonly<Record<string, {
  appId: string;
  title: string;
  context: WindowContext;
}>> = {
  "video-production": {
    appId: "video-studio",
    title: "영상작업실",
    context: { routeHref: "/video-studio?tab=publish&tool=ai-video" },
  },
};

function migratePersistedWindow(win: PersistedWindow): PersistedWindow {
  if (win.appId === "person-select") {
    return {
      ...win,
      title: typeof win.title === "string"
        ? win.title.replace(/^(?:개인별 사진 셀렉|사진선택|사진공유)(?=$| · )/u, PHOTO_PROJECTS_LABEL)
        : PHOTO_PROJECTS_LABEL,
      context: withoutPersistedDocumentTarget({
        ...win.context,
        routeHref: win.context?.routeHref || "/person-select",
        contextScope: "none",
      }),
      parentWindowId: migratePersistedAppId(win.parentWindowId) ?? undefined,
    };
  }
  if (win.appId === "photo-workspace" && win.context?.documentType === "conti") {
    return {
      ...win,
      appId: "conti",
      title: win.context.documentTitle || "콘티",
      context: { ...win.context, routeHref: "/conti" },
      parentWindowId: migratePersistedAppId(win.parentWindowId) ?? undefined,
    };
  }
  const replacement = LEGACY_WORKSPACE_WINDOWS[win.appId];
  const parentWindowId = migratePersistedAppId(win.parentWindowId) ?? undefined;
  if (!replacement) {
    const context = withoutPersistedDocumentTarget(win.context);
    const canonicalTitle: Record<string, string> = { quote: "견적서", contract: "계약서", conti: "콘티" };
    const shouldNormalizeTitle = context?.contextScope === "none" || context?.targetVerified === false;
    return {
      ...win,
      title: shouldNormalizeTitle ? canonicalTitle[win.appId] ?? win.title : win.title,
      context,
      parentWindowId,
    };
  }
  return {
    ...win,
    appId: replacement.appId,
    title: replacement.title,
    context: { ...win.context, ...replacement.context },
    parentWindowId,
  };
}

function migratePersistedAppId(appId: string | null | undefined) {
  if (!appId) return null;
  return LEGACY_WORKSPACE_WINDOWS[appId]?.appId ?? appId;
}

function isPersistedWindow(value: unknown): value is PersistedWindow {
  if (!value || typeof value !== "object") return false;
  const w = value as Record<string, unknown>;
  return typeof w.appId === "string" && typeof w.title === "string"
    && typeof w.x === "number" && typeof w.y === "number"
    && typeof w.width === "number" && typeof w.height === "number";
}

export function saveDesktopState() {
  if (typeof window === "undefined") return;
  try {
    const { windows, activeWindowId } = useOliviaDesktopStore.getState();
    const top = Object.values(windows).filter((win) => win.id === win.appId).sort((a, b) => a.zIndex - b.zIndex).slice(-MAX_RESTORED_WINDOWS);
    const payload: PersistedState = {
      version: DESKTOP_STATE_VERSION,
      windows: top.map((win) => ({
        appId: win.appId, title: win.title, x: win.x, y: win.y, width: win.width, height: win.height,
        minimized: win.minimized, snapMode: win.snapMode, previousBounds: win.previousBounds,
        context: withoutPersistedDocumentTarget(win.context),
        parentWindowId: win.parentWindowId,
      })),
      activeAppId: activeWindowId,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // localStorage 사용 불가(사파리 프라이빗 모드 등)해도 Desktop 자체는 계속 동작해야 한다.
  }
}

// knownAppIds는 호출부(OliviaDesktop.tsx)가 oliviaAppRegistry에서 뽑아 넘긴다 — 이 store
// 파일이 components/의 Registry(그리고 그 안의 무거운 앱 컴포넌트들)를 직접 import하지
// 않기 위해서다.
export function loadDesktopState(knownAppIds: Set<string>, options: { startAtHome?: boolean } = {}) {
  if (typeof window === "undefined") return;
  if (options.startAtHome) {
    useOliviaDesktopStore.setState({
      activeWindowId: null,
      dragHint: null,
      dockHint: null,
      showDesktopStash: null,
      tiledSnapshot: null,
    });
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    // 버전이 다르거나 형태가 깨져 있으면 통째로 버리고 빈 Desktop으로 시작한다(스펙 2-37) —
    // Desktop 전체가 깨지는 것보다 낫다.
    if (!MIGRATABLE_DESKTOP_STATE_VERSIONS.has(Number(parsed.version)) || !Array.isArray(parsed.windows)) return;
    // 삭제된 단독 앱은 창 자체를 버리지 않고 통합 작업실의 정확한 탭으로 옮긴다. 같은 통합
    // 작업실 창이 여러 개 남는 경우에는 z-order상 마지막 창의 위치/문맥을 사용한다.
    const migrated = parsed.windows
      .filter(isPersistedWindow)
      .map(migratePersistedWindow)
      .filter((win) => knownAppIds.has(win.appId));
    const valid = [...new Map(migrated.map((win) => [win.appId, win])).values()];
    if (valid.length === 0) return;

    let zIndex = Z_BASE;
    const windows: Record<string, OliviaWindowState> = {};
    for (const win of valid) {
      zIndex += 1;
      windows[win.appId] = {
        id: win.appId, appId: win.appId, title: win.title,
        x: win.x, y: win.y, width: win.width, height: win.height,
        minimized: Boolean(win.minimized), snapMode: win.snapMode ?? "none", previousBounds: win.previousBounds,
        context: withoutPersistedDocumentTarget(win.context),
        parentWindowId: win.parentWindowId && valid.some((candidate) => candidate.appId === win.parentWindowId) ? win.parentWindowId : undefined,
        zIndex,
      };
    }
    const migratedActiveAppId = migratePersistedAppId(parsed.activeAppId);
    const activeAppId = options.startAtHome
      ? null
      : migratedActiveAppId && windows[migratedActiveAppId] ? migratedActiveAppId : null;
    useOliviaDesktopStore.setState({
      windows, activeWindowId: activeAppId, nextZIndex: zIndex, openCount: valid.length,
    });
    // v5의 오염된 고객명/문서 없는 document scope를 한 번 정리한 뒤 즉시 v6으로 저장한다.
    saveDesktopState();
  } catch {
    // 파싱 실패 등 오염된 state는 조용히 버린다(스펙 2-37).
  }
}

export function resetDesktopSession() {
  useOliviaDesktopStore.setState({
    windows: {}, activeWindowId: null, openCount: 0, nextZIndex: Z_BASE,
    dragHint: null, dockHint: null, showDesktopStash: null, tiledSnapshot: null,
  });
  if (typeof window !== "undefined") window.localStorage.removeItem(STORAGE_KEY);
}

// windows/activeWindowId가 바뀔 때마다(드래그 중 매 픽셀 이동 포함) 곧바로 저장하면 너무
// 잦으므로 짧게 debounce한다. 이 구독은 store 생성과 동시에 한 번만 등록된다 — 어떤 컴포넌트를
// 쓰든 영속화가 자동으로 따라온다.
if (typeof window !== "undefined") {
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  useOliviaDesktopStore.subscribe((state, prevState) => {
    if (state.windows === prevState.windows && state.activeWindowId === prevState.activeWindowId) return;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(saveDesktopState, 300);
  });
}
