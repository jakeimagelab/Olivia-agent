"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { ArrowLeft, CalendarClock, ChevronDown, ChevronRight, Clipboard, FolderOpen, ImageIcon, Mail, MessageCircle, Plus, Search, Settings2, UserRound } from "lucide-react";
import { defaultSeoulDeadlineInput, formatSeoulDeadline, formatSeoulDateTimeInput } from "@/lib/person-select/date";
import { PHOTO_PROJECTS_LABEL, type PersonSelectAccessMode, type PersonSelectCustomerViewMode, type PersonSelectProjectType } from "@/lib/person-select/types";
import { PERSON_SELECT_ACCESS_MODE_LABELS, PERSON_SELECT_CUSTOMER_VIEW_LABELS, PERSON_SELECT_PROJECT_TYPE_LABELS } from "@/lib/person-select/projectSettings";
import type { MobileOliviaTarget } from "@/lib/olivia/mobile/navigation";
import { useOliviaContextStore } from "@/lib/store/oliviaContextStore";
import { PersonInvitationDialog } from "@/components/person-select/admin/PersonInvitationDialog";
import MobileBottomSheet from "./MobileBottomSheet";
import styles from "./OliviaMobileShell.module.css";
import ui from "./MobilePersonSelect.module.css";

type EventRow = {
  id: string;
  title: string;
  slug: string;
  deadline_at: string;
  status: "draft" | "open" | "closed";
  people_count: number;
  submitted_count: number;
  project_type?: PersonSelectProjectType;
  access_mode?: PersonSelectAccessMode;
  delivery_mode?: string;
  customer_view_mode?: PersonSelectCustomerViewMode;
  shared_token?: string | null;
  shared_submitted_at?: string | null;
};

type Choice = {
  id: string;
  category_key: string;
  memo: string;
  person_select_images: { original_file_name: string; thumb_url: string } | null;
};

type Person = {
  id: string;
  display_name: string;
  group_label: string | null;
  submitted_at: string | null;
  status_label: string;
  latest_activity_at: string | null;
  choices: Choice[];
  representative_image?: { thumb_url: string; original_file_name: string } | null;
  order?: { total: number };
};

type SharedSelection = { submitted_at: string; items: Array<{ image_id: string; customer_rating: number | null; memo: string; image: { original_file_name: string; thumb_url: string } | null }> };
type DetailPayload = { event: EventRow & { client_id?: string | null }; people: Person[]; shared?: { image_count: number; selection: SharedSelection | null } | null };
type EventFilter = "all" | "open" | "urgent" | "closed";
type PeopleFilter = "all" | "submitted" | "pending";

function isUrgent(event: EventRow) {
  const remaining = new Date(event.deadline_at).getTime() - Date.now();
  return event.status === "open" && remaining >= 0 && remaining <= 3 * 24 * 60 * 60 * 1000;
}

function statusLabel(status: EventRow["status"]) {
  return status === "open" ? "진행 중" : status === "closed" ? "완료" : "준비 중";
}

function percentage(done: number, total: number) {
  return total > 0 ? Math.round(done / total * 100) : 0;
}

async function jsonRequest(url: string, init?: RequestInit) {
  const response = await fetch(url, { cache: "no-store", ...init });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok) throw new Error(payload?.error || "사진선택 정보를 불러오지 못했어요.");
  return payload;
}

export default function MobilePersonSelect({ initialEventId = null, onEventChange, onRequestOlivia }: { initialEventId?: string | null; onEventChange?: (eventId: string | null) => void; onRequestOlivia: (target: MobileOliviaTarget) => void }) {
  const [events, setEvents] = useState<EventRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialEventId);
  const [detail, setDetail] = useState<DetailPayload | null>(null);
  const [eventFilter, setEventFilter] = useState<EventFilter>("all");
  const [peopleFilter, setPeopleFilter] = useState<PeopleFilter>("all");
  const [query, setQuery] = useState("");
  const [invitePersonId, setInvitePersonId] = useState<string | null>(null);
  const [selectedPerson, setSelectedPerson] = useState<Person | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<{ title: string; slug: string; deadline_at: string; project_type: PersonSelectProjectType; access_mode: PersonSelectAccessMode; customer_view_mode: PersonSelectCustomerViewMode }>({ title: "", slug: "", deadline_at: defaultSeoulDeadlineInput(), project_type: "general", access_mode: "individual", customer_view_mode: "classic" });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadEvents = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const payload = await jsonRequest("/api/person-select");
      setEvents(Array.isArray(payload.events) ? payload.events : []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "행사를 불러오지 못했어요.");
    } finally { setLoading(false); }
  }, []);

  const loadDetail = useCallback(async (eventId: string) => {
    setLoading(true); setError("");
    try {
      const payload = await jsonRequest(`/api/person-select/${encodeURIComponent(eventId)}`);
      setDetail({ event: payload.event, people: payload.people || [], shared: payload.shared });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "행사를 불러오지 못했어요.");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void loadEvents(); }, [loadEvents]);
  useEffect(() => { setSelectedId(initialEventId); }, [initialEventId]);
  useEffect(() => { if (selectedId) void loadDetail(selectedId); }, [loadDetail, selectedId]);
  useEffect(() => {
    const store = useOliviaContextStore.getState();
    store.clearWindowLink();
    store.setWorkspace("person-select", selectedId || undefined);
  }, [selectedId]);

  const filteredEvents = useMemo(() => events.filter((event) => {
    if (eventFilter === "open") return event.status === "open";
    if (eventFilter === "urgent") return isUrgent(event);
    if (eventFilter === "closed") return event.status === "closed";
    return true;
  }), [eventFilter, events]);

  const filteredPeople = useMemo(() => (detail?.people || []).filter((person) => {
    if (peopleFilter === "submitted" && !person.submitted_at) return false;
    if (peopleFilter === "pending" && person.submitted_at) return false;
    return !query.trim() || person.display_name.includes(query.trim());
  }), [detail?.people, peopleFilter, query]);

  const updateEvent = async (patch: Record<string, unknown>) => {
    if (!selectedId) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await jsonRequest(`/api/person-select/${encodeURIComponent(selectedId)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
      });
      await Promise.all([loadDetail(selectedId), loadEvents()]);
      setNotice("행사 설정을 저장했어요.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "저장하지 못했어요."); }
    finally { setBusy(false); }
  };

  const closeCreation = useCallback(() => {
    if (!busy) { setCreating(false); setError(""); }
  }, [busy]);

  const createEvent = async () => {
    if (!form.title.trim() || !form.slug.trim()) return setError("행사명과 공개 주소를 입력해 주세요.");
    setBusy(true); setError("");
    try {
      const payload = await jsonRequest("/api/person-select", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      setCreating(false);
      await loadEvents();
      setSelectedId(payload.event.id);
      onEventChange?.(payload.event.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "행사를 만들지 못했어요."); }
    finally { setBusy(false); }
  };

  const backToList = () => {
    setSelectedId(null);
    setDetail(null);
    setSelectedPerson(null);
    setInvitePersonId(null);
    setQuery("");
    setPeopleFilter("all");
    setNotice("");
    onEventChange?.(null);
  };

  if (selectedId) {
    const project = detail?.event.id === selectedId ? detail : null;
    const gallery = project?.event.delivery_mode === "gallery";
    const shared = !gallery && project?.event.access_mode === "project_shared";
    const individual = !!project && !shared && !gallery;
    const submitted = shared ? (project?.shared?.selection ? 1 : 0) : project?.people.filter((person) => person.submitted_at).length ?? 0;
    const total = shared ? 1 : project?.people.length ?? 0;
    const progress = percentage(submitted, total);
    const publicPath = !project ? "" : gallery ? `/e/${encodeURIComponent(project.event.slug)}`
      : shared ? (project.event.shared_token ? `/pick/shared/${project.event.shared_token}` : "")
      : `/pick/${encodeURIComponent(project.event.slug)}`;
    const copyLink = async () => {
      try {
        await navigator.clipboard.writeText(`${location.origin}${publicPath}`);
        setNotice(gallery ? "갤러리 링크를 복사했어요." : "선택 링크를 복사했어요.");
      } catch {
        setNotice("주소를 길게 눌러 복사해 주세요.");
      }
    };
    const invite = (person: Person) => {
      setInvitePersonId(person.id);
      setSelectedPerson(null);
    };
    const projectType = shared ? "공용 셀렉" : individual ? "개인별 셀렉" : "행사 갤러리";
    return <section className={`${styles.screenWithHeader} ${ui.root}`} aria-label={`${PHOTO_PROJECTS_LABEL} 행사 관리`} data-mobile-swipe-lock>
      <header className={ui.toolbar}>
        <button type="button" className={ui.back} onClick={backToList} aria-label="행사 목록"><ArrowLeft size={19} /> {PHOTO_PROJECTS_LABEL}</button>
        <button type="button" className={ui.tool} onClick={() => project && onRequestOlivia({ source: "person-select", title: project.event.title, eventId: project.event.id })} aria-label="Olivia에게 행사 요청">
          <MessageCircle size={16} />Olivia
        </button>
      </header>
      <div className={ui.body}>
        {error && <div role="alert" className={styles.errorState}><span>{error}</span><button type="button" onClick={() => void loadDetail(selectedId)}>다시 시도</button></div>}
        {loading || !project ? !error && <p role="status" className={ui.empty}>프로젝트를 불러오고 있어요.</p> : <>
          <div className={ui.heading}>
            <div className={ui.kicker}><span>{projectType}</span><span className={ui.state} data-open={project.event.status === "open"}>{statusLabel(project.event.status)}</span></div>
            <h1>{project.event.title}</h1>
            <p><CalendarClock size={15} />마감 {formatSeoulDeadline(project.event.deadline_at)}</p>
          </div>
          <section className={ui.summary} aria-label="제출 현황">
            <div className={ui.summaryLine}>
              <h2>{shared ? "공동 셀렉" : "고객 제출 현황"}</h2>
              <strong>{shared ? (submitted ? "제출 완료" : "제출 전") : <>{submitted}<span> / {total}명</span></>}</strong>
            </div>
            <div className={ui.meter}><i style={{width: `${progress}%`}} /></div>
            <div className={ui.stats}>{shared ? <>
              <span>등록 사진 {project.shared?.image_count ?? 0}장</span>
              <span>선택 {project.shared?.selection?.items.length ?? 0}장</span>
              <span>{PERSON_SELECT_CUSTOMER_VIEW_LABELS[project.event.customer_view_mode ?? "classic"]}</span>
            </> : <><span>제출률 {progress}%</span><span>미제출 {total - submitted}명</span></>}</div>
            {individual && <button type="button" className={`${styles.mobilePrimaryAction} ${ui.primary}`}
              disabled={!project.people.length} onClick={() => invite(project.people[0])}>
              <Mail size={18} />개인별 전달
            </button>}
            {individual && <p className={ui.help}>{project.people.length ? "고객별 접속 링크와 PIN을 복사하거나 메일로 보낼 수 있어요." : "개인별 사진을 먼저 올려 주세요."}</p>}
            <div className={ui.link}>
              <div><small>{gallery ? "갤러리 링크" : "선택 링크"}</small><span>{publicPath || "공용 링크 준비 중"}</span></div>
              <button type="button" className={ui.tool} disabled={!publicPath} onClick={() => void copyLink()}><Clipboard size={15} />복사</button>
            </div>
            {notice && <p className={ui.help} role="status">{notice}</p>}
          </section>
          <details className={ui.settings}>
            <summary><Settings2 size={17} />마감 및 공개 설정<ChevronDown size={17} /></summary>
            <div className={ui.form}>
              <label>마감 시간<input type="datetime-local" defaultValue={formatSeoulDateTimeInput(project.event.deadline_at)} onBlur={(event) => {
                if (event.target.value && event.target.value !== formatSeoulDateTimeInput(project.event.deadline_at)) void updateEvent({ deadline_at: event.target.value });
              }} /></label>
              <div className={ui.pair}>
                <button type="button" className={ui.tool} disabled={busy || project.event.status === "open"} onClick={() => void updateEvent({ status: "open" })}>행사 열기</button>
                <button type="button" className={ui.tool} disabled={busy || project.event.status === "closed"} onClick={() => { if (window.confirm("행사를 종료할까요? 고객은 더 이상 제출할 수 없습니다.")) void updateEvent({ status: "closed" }); }}>행사 종료</button>
              </div>
            </div>
          </details>
          {!shared ? <section className={ui.customers}>
            <h2>고객 목록 <span>{filteredPeople.length}명</span></h2>
            <label className={ui.search}><Search size={17} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="이름 검색" aria-label="이름 검색" /></label>
            <div className={ui.underlines} role="group" aria-label="제출 상태">
              {(["all", "submitted", "pending"] as const).map((filter) => <button type="button" key={filter}
                aria-pressed={peopleFilter === filter} onClick={() => setPeopleFilter(filter)}>{filter === "all" ? "전체" : filter === "submitted" ? "제출 완료" : "미제출"}</button>)}
            </div>
            <div className={ui.list}>{filteredPeople.map((person) => {
              const thumb = person.choices[0]?.person_select_images?.thumb_url || person.representative_image?.thumb_url;
              return <button type="button" className={ui.person} key={person.id} onClick={() => setSelectedPerson(person)}>
                <span className={ui.icon}>{thumb ? <Image src={thumb} alt="" width={44} height={48} unoptimized /> : <UserRound size={20} />}</span>
                <span className={ui.identity}><strong>{person.display_name}</strong><small>{person.group_label && `${person.group_label} · `}{person.choices.length ? `${person.choices.length}장 선택` : "선택 없음"}</small></span>
                <span className={ui.state} data-open={Boolean(person.submitted_at)}>{person.submitted_at ? "제출 완료" : person.status_label}</span>
                <ChevronRight size={17} />
              </button>;
            })}</div>
            {!filteredPeople.length && <p className={ui.empty}>해당하는 고객이 없어요.</p>}
          </section> : <section className={ui.customers}>
            <h2>고객 선택 사진 <span>{project.shared?.selection?.items.length ?? 0}장</span></h2>
            <div className={ui.choices}>{project.shared?.selection?.items.map((item) => <article key={item.image_id}>
              {item.image?.thumb_url ? <Image src={item.image.thumb_url} alt={item.image.original_file_name} width={640} height={420} unoptimized /> : <ImageIcon size={20} />}
              <div><strong>{item.image?.original_file_name || "사진"}</strong><small>{item.customer_rating ? `${item.customer_rating}점` : "선택"}</small>{item.memo && <p>{item.memo}</p>}</div>
            </article>)}</div>
            {!project.shared?.selection?.items.length && <p className={ui.empty}>아직 제출한 사진이 없어요.</p>}
          </section>}
        </>}
      </div>
      {invitePersonId && project && individual &&
        <PersonInvitationDialog key={selectedId} eventId={selectedId} people={project.people} initialPersonId={invitePersonId} onClose={() => setInvitePersonId(null)} />}
      <MobileBottomSheet open={Boolean(selectedPerson)} title={selectedPerson?.display_name || "선택 결과"}
        description={selectedPerson ? [selectedPerson.group_label, selectedPerson.submitted_at ? "제출 완료" : selectedPerson.status_label, `선택 ${selectedPerson.choices.length}장`].filter(Boolean).join(" · ") : undefined}
        onClose={() => setSelectedPerson(null)}>
        {selectedPerson && <div className={ui.customerBody}>
          {individual && <button type="button" className={`${styles.mobilePrimaryAction} ${ui.primary}`} onClick={() => invite(selectedPerson)}><Mail size={17} />개인별 전달</button>}
          <h2>선택 사진 <span>{selectedPerson.choices.length}장</span></h2>
          <div className={ui.choices}>{selectedPerson.choices.map((choice) => <article key={choice.id}>
            {choice.person_select_images?.thumb_url ? <Image src={choice.person_select_images.thumb_url} alt={choice.person_select_images.original_file_name} width={640} height={420} unoptimized /> : <ImageIcon size={20} />}
            <div><strong>{choice.person_select_images?.original_file_name || "사진"}</strong>{choice.memo && <p>{choice.memo}</p>}</div>
          </article>)}</div>
          {!selectedPerson.choices.length && <p className={ui.empty}>아직 고른 사진이 없어요.</p>}
        </div>}
      </MobileBottomSheet>
    </section>;
  }

  return <section className={`${styles.screenWithHeader} ${ui.root}`} aria-label={`${PHOTO_PROJECTS_LABEL} 목록`} data-mobile-swipe-lock>
    <header className={ui.listHeader}>
      <h1>{PHOTO_PROJECTS_LABEL}</h1>
      <button type="button" className={ui.primary} onClick={() => { setError(""); setCreating(true); }}><Plus size={17} />새 프로젝트</button>
    </header>
    <div className={ui.body}>
      <div className={ui.filters} role="group" aria-label="프로젝트 상태">
        {(["all", "open", "urgent", "closed"] as const).map((filter) => <button type="button" key={filter}
          aria-pressed={eventFilter === filter} onClick={() => setEventFilter(filter)}>{filter === "all" ? "전체" : filter === "open" ? "진행 중" : filter === "urgent" ? "마감 임박" : "완료"}</button>)}
      </div>
      {!loading && !error && <div className={ui.columnHead}><span>프로젝트 {filteredEvents.length}개</span><span>제출 현황</span></div>}
      {error && !creating ? <div role="alert" className={styles.errorState}><span>{error}</span><button type="button" onClick={() => void loadEvents()}>다시 시도</button></div>
        : loading ? <p className={ui.empty}>프로젝트를 불러오고 있어요.</p>
        : <div className={ui.list}>{filteredEvents.map((event) => {
          const shared = event.access_mode === "project_shared";
          const progress = shared ? (event.shared_submitted_at ? 100 : 0) : percentage(event.submitted_count, event.people_count);
          return <button type="button" className={ui.event} key={event.id} onClick={() => { setSelectedId(event.id); onEventChange?.(event.id); }}>
            <div className={ui.identity}>
              <div className={ui.kicker}><span className={ui.state} data-open={event.status === "open"}>{isUrgent(event) ? "마감 임박" : statusLabel(event.status)}</span>
                <span>{event.delivery_mode === "gallery" ? "행사 갤러리" : shared ? "공용 셀렉" : "개인별 셀렉"}</span></div>
              <strong>{event.title}</strong>
              <small><CalendarClock size={13} />{formatSeoulDeadline(event.deadline_at)} 마감</small>
            </div>
            <div className={ui.score}><strong>{shared ? (event.shared_submitted_at ? "제출 완료" : "제출 전") : `${event.submitted_count} / ${event.people_count}명`}</strong>
              <span className={ui.meter}><i style={{width: `${progress}%`}} /></span>
              <small>{progress}%</small>
            </div>
            <ChevronRight size={17} />
          </button>;
        })}</div>}
      {!loading && !error && !filteredEvents.length && <p className={ui.empty}>해당하는 프로젝트가 없어요.</p>}
    </div>
    <MobileBottomSheet open={creating} title="새 프로젝트" onClose={closeCreation}>
      <div className={ui.form}>
        <fieldset>
          <legend><FolderOpen size={16} />기본 정보</legend>
          <label>프로젝트명<input value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} placeholder="예: 건축사협회 프로필 촬영" /></label>
          <label>공개 주소<input value={form.slug} onChange={(event) => setForm({ ...form, slug: event.target.value })} placeholder="seogongye-2026" autoCapitalize="none" autoCorrect="off" /></label>
          <label>마감<input type="datetime-local" value={form.deadline_at} onChange={(event) => setForm({ ...form, deadline_at: event.target.value })} /></label>
        </fieldset>
        <fieldset>
          <legend><Settings2 size={16} />고객 화면 설정</legend>
          <label>프로젝트 유형<select value={form.project_type} onChange={(event) => setForm({ ...form, project_type: event.target.value as PersonSelectProjectType })}>{Object.entries(PERSON_SELECT_PROJECT_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label>접근 방식<select value={form.access_mode} onChange={(event) => setForm({ ...form, access_mode: event.target.value as PersonSelectAccessMode })}>{Object.entries(PERSON_SELECT_ACCESS_MODE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label>고객 화면<select value={form.customer_view_mode} onChange={(event) => setForm({ ...form, customer_view_mode: event.target.value as PersonSelectCustomerViewMode })}>{Object.entries(PERSON_SELECT_CUSTOMER_VIEW_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        </fieldset>
        {error && <p className={styles.mobileFormError} role="alert">{error}</p>}
        {(!form.title.trim() || !form.slug.trim()) && <p className={ui.help}>{!form.title.trim() ? "프로젝트명을 입력해 주세요." : "공개 주소를 입력해 주세요."}</p>}
        <button type="button" className={`${styles.mobilePrimaryAction} ${ui.primary}`} disabled={busy || !form.title.trim() || !form.slug.trim()} onClick={() => void createEvent()}>{busy ? "만드는 중" : "프로젝트 만들기"}</button>
      </div>
    </MobileBottomSheet>
  </section>;
}
