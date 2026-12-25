export type MobilePrimaryView =
  | "home"
  | "clients"
  | "calendar"
  | "person-select"
  | "work"
  | "more"
  | "mail"
  | "all-apps"
  | "memo"
  | "documents"
  | "voice"
  | "photo-workspace"
  | "video-workspace"
  | "bridge"
  | "prompter"
  | "photo-pending"
  | "conti"
  | "settings"
  | "memory";
export type MobileResourceType = "quote" | "contract" | "document" | "storyboard";

export type MobileOliviaTarget = {
  source: "screen" | "quote" | "contract" | "conti" | "bridge" | "photo" | "video" | "person-select";
  title: string;
  documentId?: string;
  documentType?: string;
  documentNumber?: string;
  sceneId?: string;
  clientId?: string;
  clientName?: string;
  workflowRunId?: string;
  eventId?: string;
  bridgeSelectionId?: string;
  bridgeContext?: {
    source: "local" | "nas" | "remote";
    folder: string;
    jpgCount: number;
    rawCount: number;
    selectedCount: number;
    excludedCount: number;
    completedStages: string[];
    workerOnline: boolean;
  };
};

export type MobileNavigationState =
  | { view: MobilePrimaryView; targetId?: string; workflowRunId?: string }
  | { view: "preview"; resourceType: MobileResourceType; resourceId: string; temporaryDocumentId?: string };

export function resolveMobileStartupNavigation(launch?: { appId: string; clientId?: string } | null, search = ""): MobileNavigationState {
  return launch?.appId === "customer"
    ? { view: "clients", ...(launch.clientId ? { targetId: launch.clientId } : {}) }
    // 앱은 늘 홈에서 시작한다. 폴더 보기의 아래 탭으로 돌아온 때만 누른 탭을 연다.
    : new URLSearchParams(search).has(MOBILE_TAB_RETURN) ? parseMobileNavigation(search) : { view: "home" };
}

const MOBILE_TAB_RETURN = "mobileTab";

export function mobileTabReturnUrl(view: MobilePrimaryView) {
  return view === "home" ? "/" : `/?mobileView=${encodeURIComponent(view)}&${MOBILE_TAB_RETURN}=1`;
}

const PRIMARY_VIEWS = new Set<MobilePrimaryView>([
  "home",
  "clients",
  "calendar",
  "person-select",
  "all-apps",
  "memo",
  "documents",
  "work",
  "more",
  "mail",
  "voice",
  "photo-workspace",
  "video-workspace",
  "bridge",
  "prompter",
  "photo-pending",
  "conti",
  "settings",
  "memory",
]);
const RESOURCE_TYPES = new Set<MobileResourceType>(["quote", "contract", "document", "storyboard"]);

export function parseMobileNavigation(search: string): MobileNavigationState {
  const params = new URLSearchParams(search);
  const view = params.get("mobileView");
  if (view === "preview") {
    const resourceType = params.get("resourceType") as MobileResourceType | null;
    const resourceId = params.get("resourceId")?.trim();
    if (resourceType && RESOURCE_TYPES.has(resourceType) && resourceId) {
      const temporaryDocumentId = params.get("temporaryDocumentId")?.trim() || undefined;
      return { view, resourceType, resourceId, ...(temporaryDocumentId ? { temporaryDocumentId } : {}) };
    }
  }
  const targetId = params.get("mobileTargetId")?.trim() || undefined;
  const workflowRunId = params.get("mobileWorkflowRunId")?.trim() || undefined;
  return PRIMARY_VIEWS.has(view as MobilePrimaryView)
    ? { view: view as MobilePrimaryView, ...(targetId ? { targetId } : {}), ...(workflowRunId ? { workflowRunId } : {}) }
    : { view: "home" };
}

export function buildMobileNavigationUrl(currentHref: string, state: MobileNavigationState) {
  const url = new URL(currentHref, "https://olivia.local");
  url.searchParams.delete(MOBILE_TAB_RETURN);
  if (state.view === "home") url.searchParams.delete("mobileView");
  else url.searchParams.set("mobileView", state.view);

  if (state.view === "preview") {
    url.searchParams.set("resourceType", state.resourceType);
    url.searchParams.set("resourceId", state.resourceId);
    if (state.temporaryDocumentId) url.searchParams.set("temporaryDocumentId", state.temporaryDocumentId);
    else url.searchParams.delete("temporaryDocumentId");
    url.searchParams.delete("mobileTargetId");
    url.searchParams.delete("mobileWorkflowRunId");
  } else {
    url.searchParams.delete("resourceType");
    url.searchParams.delete("resourceId");
    url.searchParams.delete("temporaryDocumentId");
    if (state.targetId) url.searchParams.set("mobileTargetId", state.targetId);
    else url.searchParams.delete("mobileTargetId");
    if (state.workflowRunId) url.searchParams.set("mobileWorkflowRunId", state.workflowRunId);
    else url.searchParams.delete("mobileWorkflowRunId");
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

/** 아래 탭 5개. 나머지 화면은 모두 더보기 아래에 있다. */
export const MOBILE_TABS = [
  { view: "home", label: "홈" },
  { view: "calendar", label: "일정" },
  { view: "work", label: "업무" },
  { view: "person-select", label: "셀렉" },
  { view: "more", label: "더보기" },
] as const satisfies ReadonlyArray<{ view: MobilePrimaryView; label: string }>;

export type MobileTab = typeof MOBILE_TABS[number]["view"];

/** 지금 화면이 속한 아래 탭. 문서 미리보기는 탭이 없는 전체 화면이다. */
export function primaryViewForNavigation(state: MobileNavigationState): MobileTab | null {
  if (state.view === "preview") return null;
  return MOBILE_TABS.find(({ view }) => view === state.view)?.view ?? "more";
}
