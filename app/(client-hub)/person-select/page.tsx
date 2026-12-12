"use client";

import { useEffect, useState, type FormEvent } from "react";
import { CalendarDays, ChevronRight, Plus, UserCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useDesktopWindowRoute } from "@/lib/desktopWindowContext";
import { categoriesForProjectType, DEFAULT_PERSON_SELECT_RETOUCH_OPTIONS, PHOTO_PROJECTS_LABEL, type PersonSelectAccessMode, type PersonSelectCustomerViewMode, type PersonSelectProjectType } from "@/lib/person-select/types";
import { PERSON_SELECT_ACCESS_MODE_LABELS, PERSON_SELECT_CUSTOMER_VIEW_LABELS, PERSON_SELECT_PROJECT_TYPE_LABELS } from "@/lib/person-select/projectSettings";
import { defaultSeoulDeadlineInput, formatSeoulDeadline } from "@/lib/person-select/date";
import { emitShellSelection } from "@/lib/olivia/desktop/shellSelection";
import { ApiResponseError, readApiResponse } from "@/lib/http/apiResponse";
import { KIOSK_API, type KioskProject } from "@/lib/photo-share/kiosk/types";
import { KioskAdminPasswordForm } from "@/components/photo-share/kiosk/KioskAdminPasswordForm";
import KioskProjectFields from "@/components/photo-share/kiosk/KioskProjectFields";
import { KioskUploadCredentials } from "@/components/photo-share/kiosk/KioskUploadCredentials";
import kioskStyles from "@/components/photo-share/kiosk/KioskAdmin.module.css";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";

type EventRow = { id: string; title: string; slug: string; deadline_at: string; status: string; people_count: number; submitted_count: number; project_type?: PersonSelectProjectType; access_mode?: PersonSelectAccessMode; customer_view_mode?: PersonSelectCustomerViewMode };
type CreatedKiosk = { project: KioskProject; uploadToken: string };

export default function PersonSelectPage() {
  const router = useRouter();
  const windowRoute = useDesktopWindowRoute();
  const [events, setEvents] = useState<EventRow[]>([]);
  const [kiosks, setKiosks] = useState<KioskProject[]>([]);
  const [createdKiosk, setCreatedKiosk] = useState<CreatedKiosk | null>(null);
  const [kioskAuthRequired, setKioskAuthRequired] = useState(false);
  const [kioskLoading, setKioskLoading] = useState(true);
  const [kioskRefresh, setKioskRefresh] = useState(0);
  const [creatingKiosk, setCreatingKiosk] = useState(false);
  const [kioskError, setKioskError] = useState("");
  const [isKiosk, setIsKiosk] = useState(false);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState(() => ({
    title: "", slug: "", deadline_at: defaultSeoulDeadlineInput(),
    project_type: "general" as PersonSelectProjectType, access_mode: "individual" as PersonSelectAccessMode,
    customer_view_mode: "classic" as PersonSelectCustomerViewMode,
  }));
  const navigate = (href: string) => windowRoute.navigate ? windowRoute.navigate(href, PHOTO_PROJECTS_LABEL) : router.push(href);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const response = await fetch("/api/person-select", { cache: "no-store" });
        const data = await readApiResponse<{ events: EventRow[] }>(response, PHOTO_PROJECTS_LABEL);
        if (active) setEvents(data.events);
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : "프로젝트를 불러오지 못했습니다.");
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(KIOSK_API, { cache: "no-store", signal: controller.signal });
        const data = await readApiResponse<{ projects: KioskProject[] }>(response, "키오스크 프로젝트");
        if (controller.signal.aborted) return;
        setKiosks(data.projects);
        setKioskAuthRequired(false);
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiResponseError && cause.status === 401) setKioskAuthRequired(true);
        else setKioskError(cause instanceof Error ? cause.message : "키오스크 목록을 불러오지 못했습니다.");
      } finally {
        if (!controller.signal.aborted) setKioskLoading(false);
      }
    })();
    return () => controller.abort();
  }, [kioskRefresh]);

  function reloadKiosksAfterAuthentication() {
    setKioskError("");
    setKioskLoading(true);
    setKioskRefresh((value) => value + 1);
  }

  useEffect(() => {
    emitShellSelection({
      sourceAppId: "person-select",
      sourceWindowId: "person-select",
      itemId: "event-list",
      title: "프로젝트 목록",
      subtitle: PHOTO_PROJECTS_LABEL,
      next: "프로젝트를 고르면 진행 현황과 사진을 확인할 수 있습니다.",
      context: { contextScope: "none", routeHref: "/person-select", documentTitle: "프로젝트 목록" },
    });
  }, []);

  async function create() {
    setError("");
    try {
      const response = await fetch("/api/person-select", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, categories: categoriesForProjectType(form.project_type), retouch_options: DEFAULT_PERSON_SELECT_RETOUCH_OPTIONS }),
      });
      const data = await readApiResponse<{ event: EventRow }>(response, "프로젝트 만들기");
      navigate("/person-select/" + data.event.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "프로젝트를 만들지 못했어요.");
    }
  }

  async function createKiosk(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (kioskAuthRequired || kioskLoading || creatingKiosk) return;
    const body = new FormData(event.currentTarget);
    setCreatingKiosk(true);
    setKioskError("");
    try {
      const response = await fetch(KIOSK_API, { method: "POST", body });
      const data = await readApiResponse<CreatedKiosk>(response, "키오스크 만들기");
      setKiosks((current) => [data.project, ...current]);
      setCreatedKiosk(data);
      setShowForm(false);
    } catch (cause) {
      if (cause instanceof ApiResponseError && cause.status === 401) setKioskAuthRequired(true);
      else setKioskError(cause instanceof Error ? cause.message : "키오스크를 만들지 못했습니다.");
    } finally {
      setCreatingKiosk(false);
    }
  }

  const projectTypeField = (
    <label className={styles.field}>
      프로젝트 유형
      <select className={styles.select} value={isKiosk ? "kiosk" : form.project_type} onChange={(event) => {
        const type = event.target.value;
        setIsKiosk(type === "kiosk");
        if (type !== "kiosk") setForm({ ...form, project_type: type as PersonSelectProjectType });
      }}>
        {Object.entries(PERSON_SELECT_PROJECT_TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        <option value="kiosk">현장 키오스크</option>
      </select>
    </label>
  );

  return (
    <main className={styles.shell}>
      <header className={styles.header}>
        <div className={styles.headerLeft}>
          <div className={styles.emptyIcon} style={{ margin: 0, width: 44, height: 44 }}><UserCheck size={21} /></div>
          <div><h1>{PHOTO_PROJECTS_LABEL}</h1><p>사진 셀렉과 현장 키오스크 프로젝트를 관리합니다.</p></div>
        </div>
        <button className={showForm ? styles.secondary : styles.primary} onClick={() => setShowForm((value) => !value)}>
          <Plus size={16} strokeWidth={2} />{showForm ? "입력 닫기" : "새 프로젝트"}
        </button>
      </header>
      <section className={styles.body}>
        {showForm && (
          <section className={styles.panel} style={{ padding: 22, marginBottom: 22 }}>
            {isKiosk ? (
              <>
                <div className={styles.formGrid} style={{ marginBottom: 18 }}>{projectTypeField}</div>
                <form onSubmit={createKiosk}>
                  <KioskProjectFields />
                  {kioskError && <div className={styles.warning} role="alert">{kioskError}</div>}
                  {!kioskAuthRequired && (
                    <div className={styles.formActions}>
                      <button className={styles.primary} disabled={creatingKiosk || kioskLoading} type="submit">
                        {creatingKiosk ? "만드는 중…" : "프로젝트 만들기"}
                      </button>
                    </div>
                  )}
                </form>
                {kioskAuthRequired && <KioskAdminPasswordForm onAuthenticated={reloadKiosksAfterAuthentication} loading={kioskLoading} />}
              </>
            ) : (
              <>
                <div className={styles.formGrid}>
                  <label className={styles.field + " " + styles.fieldFull}>프로젝트명
                    <input className={styles.input} value={form.title} placeholder="예: 건축사협회 프로필 사진선택" onChange={(event) => setForm({ ...form, title: event.target.value })} />
                  </label>
                  <label className={styles.field}>공개 주소
                    <input className={styles.input} value={form.slug} placeholder="예: architect-2026 (영문·숫자·-)" onChange={(event) => setForm({ ...form, slug: event.target.value })} />
                  </label>
                  <label className={styles.field}>마감일 (KST)
                    <input className={styles.input} type="datetime-local" value={form.deadline_at} onChange={(event) => setForm({ ...form, deadline_at: event.target.value })} />
                  </label>
                  {projectTypeField}
                  <label className={styles.field}>접근 방식
                    <select className={styles.select} value={form.access_mode} onChange={(event) => setForm({ ...form, access_mode: event.target.value as PersonSelectAccessMode })}>
                      {Object.entries(PERSON_SELECT_ACCESS_MODE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </label>
                  <label className={styles.field}>고객 화면 방식
                    <select className={styles.select} value={form.customer_view_mode} onChange={(event) => setForm({ ...form, customer_view_mode: event.target.value as PersonSelectCustomerViewMode })}>
                      {Object.entries(PERSON_SELECT_CUSTOMER_VIEW_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </label>
                  <div className={styles.field + " " + styles.fieldFull}>
                    <label>추천 사진 항목</label>
                    <div className={styles.notice}>
                      {categoriesForProjectType(form.project_type).map((item) => item.label + " " + item.pick + "장").join(" / ")}
                      <br />생성한 뒤 항목명과 장수를 프로젝트별로 바꿀 수 있습니다. 상품과 추가 보정은 새 프로젝트에 자동 적용되지 않습니다.
                    </div>
                  </div>
                </div>
                {error && <div className={styles.warning}>{error}</div>}
                <div className={styles.formActions}>
                  <button className={styles.primary} disabled={!form.title.trim() || !form.slug.trim()} onClick={create}>프로젝트 만들기</button>
                </div>
              </>
            )}
          </section>
        )}
        {createdKiosk && (
          <section className={styles.panel + " " + kioskStyles.panel} style={{ marginBottom: 18 }}>
            <h2>{createdKiosk.project.title} 업로드 정보</h2>
            <KioskUploadCredentials projectId={createdKiosk.project.id} token={createdKiosk.uploadToken} />
            <div className={styles.formActions}>
              <button type="button" className={styles.primary} onClick={() => {
                navigate("/person-select/kiosk/" + createdKiosk.project.id);
                setCreatedKiosk(null);
              }}>관리 화면 열기</button>
            </div>
          </section>
        )}
        {loading ? (
          <div className={styles.loading}>프로젝트를 불러오는 중이에요</div>
        ) : events.length === 0 && kiosks.length === 0 && !kioskLoading && !kioskAuthRequired ? (
          <div className={styles.empty}><div><div className={styles.emptyIcon}><UserCheck /></div><h2>등록된 프로젝트가 없어요.</h2><p>새 프로젝트를 만들고 사진을 올려주세요.</p></div></div>
        ) : (
          <div className={styles.eventList}>{events.map((event) => {
            const shared = event.access_mode === "project_shared";
            return (
              <button key={event.id} className={styles.eventRow} onClick={() => navigate("/person-select/" + event.id)}>
                <div><strong>{event.title}</strong><small>{shared ? PERSON_SELECT_ACCESS_MODE_LABELS.project_shared : PERSON_SELECT_ACCESS_MODE_LABELS.individual} · {PERSON_SELECT_CUSTOMER_VIEW_LABELS[event.customer_view_mode ?? "classic"]}</small></div>
                <div><small>{shared ? "공유" : "사람"}</small><strong>{shared ? "프로젝트" : event.people_count + "명"}</strong></div>
                <div><small>제출 완료</small><strong>{shared ? (event.submitted_count ? "제출" : "미제출") : event.submitted_count + " / " + event.people_count}</strong></div>
                <div><small><CalendarDays size={13} /> 마감</small><strong>{formatSeoulDeadline(event.deadline_at)}</strong></div>
                <span className={styles.status + (event.status === "open" ? "" : " " + styles.statusIdle)}>
                  {event.status === "open" ? "열림" : event.status === "closed" ? "마감" : "준비 중"}
                </span><ChevronRight size={17} />
              </button>
            );
          })}</div>
        )}
        {kiosks.length > 0 && (
          <div className={styles.eventList + " " + kioskStyles.kioskList} aria-label="현장 키오스크 프로젝트">
            {kiosks.map((project) => (
              <button className={styles.eventRow + " " + kioskStyles.kioskRow} key={project.id} onClick={() => navigate("/person-select/kiosk/" + project.id)}>
                <span><strong>{project.title}</strong><small>{project.event_name}</small></span>
                <span><small>{project.event_datetime}</small><strong>{project.venue}</strong></span>
                <span className={styles.status + " " + styles.statusIdle}>현장 키오스크</span><ChevronRight size={17} />
              </button>
            ))}
          </div>
        )}
        {kioskAuthRequired && !showForm && (
          <section className={styles.panel + " " + kioskStyles.panel}>
            <h2>키오스크 관리</h2>
            {kioskError && <div className={styles.warning} role="alert">{kioskError}</div>}
            <KioskAdminPasswordForm onAuthenticated={reloadKiosksAfterAuthentication} loading={kioskLoading} />
          </section>
        )}
      </section>
    </main>
  );
}
