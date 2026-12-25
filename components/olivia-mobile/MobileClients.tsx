"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Phone, Plus } from "lucide-react";
import ClientFormModal, { type ClientEditSource } from "@/app/(client-hub)/clients/_components/ClientFormModal";
import { usePhotoProjectNotifications } from "@/components/photo-storage/PhotoProjectNotificationProvider";
import { clientChecklist } from "@/lib/olivia/mobile/clientChecklist";
import type { MobileOliviaTarget, MobileResourceType } from "@/lib/olivia/mobile/navigation";
import { PHOTO_PROJECTS_LABEL } from "@/lib/person-select/types";
import { useOliviaContextStore } from "@/lib/store/oliviaContextStore";
import { useOliviaConversationStore } from "@/lib/store/useOliviaConversationStore";
import type { WorkflowChecksState } from "@/lib/workflowChecks";
import MobileBottomSheet from "./MobileBottomSheet";
import MobileClientSteps from "./MobileClientSteps";
import { MobileInput, MobileInputDock } from "./MobileInput";
import { MobileUndoStrip } from "./MobileUndo";
import { MobileTabs } from "./MobileWork";
import ui from "./MobileUi.module.css";

type ClientListItem = {
  id: string;
  hospital_name?: string | null;
  name?: string | null;
  contact_name?: string | null;
  manager_name?: string | null;
  phone?: string | null;
  specialty?: string | null;
  email?: string | null;
  director_name?: string | null;
  address?: string | null;
  website_url?: string | null;
  instagram_url?: string | null;
  naver_place_url?: string | null;
  manager_staff?: string | null;
  referral_source?: string | null;
  notes?: string | null;
  memo?: string | null;
  created_at?: string | null;
  next_action?: { currentStepName?: string; label?: string; progress?: number } | null;
  active_run?: { current_step_key?: string | null; status?: string | null; updated_at?: string | null } | null;
};

type ClientDetail = {
  id: string;
  hospital_name?: string | null;
  name?: string | null;
  contact_name?: string | null;
  manager_name?: string | null;
  phone?: string | null;
  email?: string | null;
  specialty?: string | null;
  director_name?: string | null;
  address?: string | null;
  website_url?: string | null;
  instagram_url?: string | null;
  naver_place_url?: string | null;
  manager_staff?: string | null;
  referral_source?: string | null;
  notes?: string | null;
  memo?: string | null;
};

type ClientDetailResponse = {
  client: ClientDetail;
  workflowRun?: { id: string; project_name?: string | null; shoot_date?: string | null; checks?: WorkflowChecksState | null; current_step_key?: string | null; status?: string | null; updated_at?: string | null; created_at?: string | null } | null;
  workflowRuns?: Array<{ id: string; project_name?: string | null; client_name?: string | null; current_step_key?: string | null; status?: string | null; updated_at?: string | null; created_at?: string | null }>;
  resourceIds?: { quote?: string | null; contract?: string | null; conti?: string | null };
  resourceMeta?: { quote?: { isApproved?: boolean } | null; contract?: { signed?: boolean; createdAt?: string | null } | null } | null;
  quotes?: Array<{ id: string; quote_number?: string | null; title?: string | null }>;
  contracts?: Array<{ id: string; quote_number?: string | null }>;
  personSelectEvent?: { id: string; title: string } | null;
};

type ClientFilter = "all" | "active" | "shooting" | "completed";

function clientName(client: Pick<ClientListItem | ClientDetail, "hospital_name" | "name">) {
  return client.hospital_name || client.name || "이름 없는 고객";
}

function contactName(client: Pick<ClientListItem | ClientDetail, "contact_name" | "manager_name">) {
  return client.contact_name || client.manager_name || "담당자 미등록";
}

function phoneHref(phone: string) {
  return phone.replace(/[^0-9+]/g, "");
}

function recentDate(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" });
}

function progressText(client: ClientListItem) {
  const action = client.next_action;
  if (action?.label) return action.label;
  if (action?.currentStepName) return `${action.currentStepName} 진행 중`;
  return client.active_run ? "프로젝트 진행 중" : "진행 기록 없음";
}

export default function MobileClients({ initialClientId, initialWorkflowRunId, onClientChange, onWorkflowRunChange, onOpenPreview, onOpenConti, onOpenPersonSelect, onBack, onRequestOlivia }: {
  initialClientId?: string | null;
  initialWorkflowRunId?: string | null;
  onClientChange?: (clientId: string | null) => void;
  onWorkflowRunChange?: (workflowRunId: string | null) => void;
  onOpenPreview: (resource: { resourceType: MobileResourceType; resourceId: string }) => void;
  onOpenConti: (runId: string) => void;
  onOpenPersonSelect: (eventId: string) => void;
  onBack: () => void;
  onRequestOlivia: (target: MobileOliviaTarget) => void;
}) {
  const [clients, setClients] = useState<ClientListItem[]>([]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ClientFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(initialClientId ?? null);
  const [detail, setDetail] = useState<ClientDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState("");
  const [editOpen, setEditOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [runSheetOpen, setRunSheetOpen] = useState(false);
  const [text, setText] = useState("");
  const [focusKey, setFocusKey] = useState(0);
  const detailRequestRef = useRef(0);
  /** '고객 정보만 보기'를 고른 고객. 이때는 촬영 건을 자동으로 열지 않는다. */
  const infoOnlyRef = useRef<string | null>(null);
  const { projects } = usePhotoProjectNotifications();
  const isSending = useOliviaConversationStore((state) => state.isSending);

  const onWorkflowRunChangeRef = useRef(onWorkflowRunChange);
  onWorkflowRunChangeRef.current = onWorkflowRunChange;

  const loadClients = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/clients?scope=list", { cache: "no-store" });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) throw new Error(payload?.error || "고객 목록을 불러오지 못했어요.");
      setClients(Array.isArray(payload.clients) ? payload.clients : []);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "고객 목록을 불러오지 못했어요.");
    } finally {
      setLoading(false);
    }
  }, []);

  const openClient = useCallback(async (clientId: string, workflowRunId?: string | null, quiet = false) => {
    const requestId = ++detailRequestRef.current;
    setSelectedId(clientId);
    if (!quiet) { setDetail(null); setDetailLoading(true); }
    setError("");
    try {
      const [response, eventsResponse] = await Promise.all([
        fetch(`/api/clients/${encodeURIComponent(clientId)}?${workflowRunId ? `workflowRunId=${encodeURIComponent(workflowRunId)}&strictWorkflowRunId=1` : "workflowMode=client-only"}`, { cache: "no-store" }),
        fetch("/api/person-select", { cache: "no-store" }).catch(() => null),
      ]);
      const [payload, eventsPayload] = await Promise.all([response.json().catch(() => null), eventsResponse?.json().catch(() => null)]);
      if (!response.ok || !payload?.ok) throw new Error(payload?.error || "고객 정보를 불러오지 못했어요.");
      if (detailRequestRef.current !== requestId) return;
      // 진행 중인 촬영 건이 하나뿐이면 고르게 하지 않고 바로 연다.
      const activeRuns = (payload.workflowRuns ?? []).filter((run: { status?: string | null }) => run.status === "active");
      if (!workflowRunId && activeRuns.length === 1 && infoOnlyRef.current !== clientId && onWorkflowRunChangeRef.current) {
        onWorkflowRunChangeRef.current(activeRuns[0].id);
        return;
      }
      const personSelectEvent = Array.isArray(eventsPayload?.events) ? eventsPayload.events.find((event: { client_id?: string | null }) => event.client_id === clientId) ?? null : null;
      setDetail({ ...payload, personSelectEvent });
      const client = payload.client as ClientDetail;
      useOliviaContextStore.getState().setWorkspace("clients", clientId);
      useOliviaContextStore.getState().setContextLink({
        clientId,
        clientName: clientName(client),
        projectId: workflowRunId ? payload.workflowRun?.id : undefined,
        projectName: payload.workflowRun?.project_name,
        clientSource: "explicit",
      });
    } catch (loadError) {
      if (detailRequestRef.current !== requestId) return;
      setError(loadError instanceof Error ? loadError.message : "고객 정보를 불러오지 못했어요.");
    } finally {
      if (detailRequestRef.current === requestId) setDetailLoading(false);
    }
  }, []);

  useEffect(() => { void loadClients(); }, [loadClients]);
  useEffect(() => {
    if (initialClientId) {
      void openClient(initialClientId, initialWorkflowRunId);
      return;
    }
    detailRequestRef.current += 1;
    setSelectedId(null);
    setDetail(null);
    setDetailLoading(false);
  }, [initialClientId, initialWorkflowRunId, openClient]);
  useEffect(() => {
    const refresh = () => void loadClients();
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loadClients]);

  const closeRunSheet = useCallback(() => setRunSheetOpen(false), []);

  const filteredClients = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase("ko-KR");
    return clients.filter((client) => {
      if (filter === "active" && (!client.active_run || client.active_run.status === "completed")) return false;
      if (filter === "shooting" && !/shoot|촬영/i.test(`${client.active_run?.current_step_key || ""} ${client.next_action?.currentStepName || ""}`)) return false;
      if (filter === "completed" && client.active_run?.status !== "completed") return false;
      return !normalized || `${clientName(client)} ${contactName(client)} ${client.phone || ""}`.toLocaleLowerCase("ko-KR").includes(normalized);
    });
  }, [clients, filter, query]);

  if (selectedId) {
    const fallback = clients.find((client) => client.id === selectedId) || null;
    const client = detail?.client || fallback;
    const phone = client?.phone?.trim() || "";
    const run = detail?.workflowRun ?? null;
    const steps = run && detail ? clientChecklist({ checks: run.checks, resourceIds: detail.resourceIds, resourceMeta: detail.resourceMeta }) : [];
    const quoteId = detail?.resourceIds?.quote || (run ? undefined : detail?.quotes?.[0]?.id);
    const contractId = detail?.resourceIds?.contract || (run ? undefined : detail?.contracts?.[0]?.id);
    const contiId = detail?.resourceIds?.conti;
    const selectEvent = detail?.personSelectEvent;
    const nasPath = run ? projects.find(({ workflow_run_id }) => workflow_run_id === run.id)?.source_relative_path : undefined;
    const openQuote = quoteId ? () => onOpenPreview({ resourceType: "quote", resourceId: quoteId }) : undefined;
    const openContract = contractId ? () => onOpenPreview({ resourceType: "contract", resourceId: contractId }) : undefined;
    const openConti = contiId ? () => onOpenConti(contiId) : undefined;
    const openSelect = selectEvent ? () => onOpenPersonSelect(selectEvent.id) : undefined;
    const closeDetail = () => {
      detailRequestRef.current += 1;
      infoOnlyRef.current = null;
      useOliviaContextStore.getState().clearWindowLink();
      setSelectedId(null);
      setDetail(null);
      setError("");
      onClientChange?.(null);
    };
    const pickRun = (runId: string | null) => {
      infoOnlyRef.current = runId ? null : selectedId;
      setRunSheetOpen(false);
      if (onWorkflowRunChange) onWorkflowRunChange(runId);
      else void openClient(selectedId, runId);
    };
    const ask = (value: string) => {
      setText("");
      void useOliviaConversationStore.getState().sendMessage(value);
      onRequestOlivia({ source: "screen", title: run?.project_name || clientName(client!), clientId: selectedId, clientName: clientName(client!), workflowRunId: run?.id });
    };
    const editClient: ClientEditSource | null = client ? {
      id: client.id,
      name: clientName(client),
      director_name: client.director_name || "",
      manager_name: contactName(client) === "담당자 미등록" ? "" : contactName(client),
      phone: client.phone || "",
      department: client.specialty || "",
      email: client.email || "",
      address: client.address || "",
      website_url: client.website_url || "",
      instagram_url: client.instagram_url || "",
      naver_place_url: client.naver_place_url || "",
      manager_staff: client.manager_staff || "",
      referral_source: client.referral_source || "",
      notes: client.notes || "",
      memo: client.memo || "",
    } : null;
    return (
      <section className={ui.page} aria-label="고객 상세" data-mobile-swipe-lock>
        <header className={ui.top}>
          <button type="button" className={ui.back} aria-label="고객 목록" onClick={closeDetail}><ChevronLeft size={24} /></button>
          <h1>{client ? clientName(client) : "고객"}</h1>
          {phone ? <a className={ui.button} href={`tel:${phoneHref(phone)}`}><Phone size={17} />전화</a> : null}
        </header>
        {error ? <div className={ui.card} data-tone="fail"><p className={ui.error} role="alert">{error}</p><button type="button" className={ui.button} onClick={() => void openClient(selectedId, initialWorkflowRunId)}>다시 불러오기</button></div> : detailLoading || !client || !detail ? (
          <p className={ui.empty} role="status">고객 정보를 불러오는 중이에요</p>
        ) : <>
          <section className={ui.card} aria-label="요약">
            <div className={ui.cardText}>
              <strong>{run ? run.project_name || "촬영 건" : clientName(client)}</strong>
              <span>{run ? [run.shoot_date ? `촬영 ${recentDate(run.shoot_date)}` : "촬영일 미정", `체크 ${steps.filter(({ state }) => state === "done").length} / ${steps.length}`].join(" · ") : [contactName(client), client.specialty].filter(Boolean).join(" · ")}</span>
            </div>
            {openQuote || openContract || openConti || openSelect || nasPath ? <div className={ui.wrap}>
              {openQuote ? <button type="button" className={ui.chip} onClick={openQuote}>견적서</button> : null}
              {openContract ? <button type="button" className={ui.chip} onClick={openContract}>계약서</button> : null}
              {openConti ? <button type="button" className={ui.chip} onClick={openConti}>콘티</button> : null}
              {openSelect ? <button type="button" className={ui.chip} onClick={openSelect}>{PHOTO_PROJECTS_LABEL}</button> : null}
              {nasPath ? <a className={ui.chip} href={`/remote-files?path=${encodeURIComponent(nasPath)}`}>NAS 폴더</a> : null}
            </div> : null}
          </section>
          {run ? <MobileClientSteps key={run.id} steps={steps} workflowRunId={run.id} onChanged={() => openClient(selectedId, run.id, true)}
            onAsk={(value) => { setText(value); setFocusKey((key) => key + 1); }}
            onOpen={{
              quote: openQuote && { label: "견적서 보기", run: openQuote }, contract: openContract && { label: "계약서 보기", run: openContract },
              conti: openConti && { label: "콘티 보기", run: openConti }, select: openSelect && { label: "셀렉 현황 보기", run: openSelect },
              raw: openSelect && { label: "RAW 매칭하러 가기", run: openSelect },
            }} />
            : <section className={ui.section}>
              <h2>촬영 건</h2>
              {detail.workflowRuns?.length ? <div className={ui.rows}>{detail.workflowRuns.map((item) => <button type="button" key={item.id} className={ui.row} onClick={() => pickRun(item.id)}><span className={ui.rowText}>{item.project_name || item.client_name || "촬영 건"}<small>{item.status === "completed" ? "완료" : "진행 중"}</small></span><ChevronRight size={18} /></button>)}</div>
                : <p className={ui.hint}>진행 중인 촬영 건이 없어요</p>}
            </section>}
          <section className={ui.section}>
            <h2>고객 정보</h2>
            <div className={ui.rows}>
              <div className={ui.row}><span className={ui.rowText}>{contactName(client)}<small>{phone || "등록된 연락처가 없어요"}</small></span>{phone ? <a className={ui.button} href={`sms:${phoneHref(phone)}`}>문자</a> : null}</div>
              <button type="button" className={ui.row} onClick={() => setEditOpen(true)}><span className={ui.rowText}>고객 정보 수정</span><ChevronRight size={18} /></button>
              {run ? <button type="button" className={ui.row} onClick={() => setRunSheetOpen(true)}><span className={ui.rowText}>다른 촬영 건 보기</span><ChevronRight size={18} /></button> : null}
            </div>
          </section>
          <MobileUndoStrip dock />
          <MobileInputDock><MobileInput value={text} onChange={setText} onSubmit={ask} focusKey={focusKey} busy={isSending} label={`${clientName(client)} 건 물어보기`} placeholder={`${clientName(client)} 건 물어보기`} /></MobileInputDock>
        </>}
        <ClientFormModal open={editOpen} mode="edit" client={editClient} onClose={() => setEditOpen(false)} onSaved={() => { setEditOpen(false); void loadClients(); void openClient(selectedId, detail?.workflowRun?.id); }} />
        <MobileBottomSheet open={runSheetOpen} title="촬영 건 선택" description="고른 촬영 건의 체크리스트와 문서만 보여드려요." onClose={closeRunSheet}>
          <div className={ui.sheetBody}><div className={ui.rows}>
            {(detail?.workflowRuns || []).map((item) => <button type="button" key={item.id} className={ui.row} onClick={() => pickRun(item.id)}><span className={ui.rowText}>{item.project_name || item.client_name || "촬영 건"}<small>{item.status === "completed" ? "완료" : "진행 중"}</small></span>{item.id === run?.id ? <span className={ui.badge}>보는 중</span> : <ChevronRight size={18} />}</button>)}
            <button type="button" className={ui.row} onClick={() => pickRun(null)}><span className={ui.rowText}>고객 정보만 보기</span><ChevronRight size={18} /></button>
          </div></div>
        </MobileBottomSheet>
      </section>
    );
  }

  return (
    <section className={ui.page} aria-label="고객" data-mobile-swipe-lock>
      <header className={ui.top}><button type="button" className={ui.back} aria-label="뒤로" onClick={onBack}><ChevronLeft size={24} /></button><h1>고객{loading ? null : <small>{filteredClients.length}</small>}</h1><button type="button" className={ui.button} onClick={() => setCreateOpen(true)}><Plus size={17} />등록</button></header>
      <input type="search" className={ui.field} style={{ flex: "none" }} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="병원명 또는 담당자 검색" aria-label="고객 검색" />
      <MobileTabs label="고객 나누기" value={filter} onChange={setFilter} tabs={[{ id: "all", label: "전체" }, { id: "active", label: "진행 중" }, { id: "shooting", label: "촬영 예정" }, { id: "completed", label: "완료" }]} />
      {error ? <div className={ui.card} data-tone="fail"><p className={ui.error} role="alert">{error}</p><button type="button" className={ui.button} onClick={() => void loadClients()}>다시 불러오기</button></div> : loading && !clients.length ? <p className={ui.empty} role="status">고객을 불러오는 중이에요</p> : filteredClients.length ? (
        <div className={ui.rows}>{filteredClients.map((client) => (
          <button type="button" key={client.id} className={ui.row} onClick={() => onClientChange ? onClientChange(client.id) : void openClient(client.id)}>
            <span className={ui.rowText}>{clientName(client)}<small>{contactName(client)} · {progressText(client)}</small></span><time>{recentDate(client.active_run?.updated_at || client.created_at)}</time><ChevronRight size={18} />
          </button>
        ))}</div>
      ) : <p className={ui.empty}>{query || filter !== "all" ? "해당하는 고객이 없어요" : "등록된 고객이 없어요"}</p>}
      <ClientFormModal open={createOpen} mode="create" onClose={() => setCreateOpen(false)} onSaved={(clientId) => {
        setCreateOpen(false);
        void loadClients();
        onClientChange?.(clientId);
      }} />
    </section>
  );
}
