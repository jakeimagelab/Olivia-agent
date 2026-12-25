"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { PersonInvitationDialog } from "@/components/person-select/admin/PersonInvitationDialog";
import { STAGE_LABEL } from "@/components/olivia-os/photoTaskLabels";
import { PHOTO_TASK_JOBS_CHANGED, usePhotoTaskJobs, type PhotoTaskJob } from "@/components/olivia-os/usePhotoTaskJobs";
import { NAS_BLOCKED_TEXT, photoFailureReason } from "@/lib/olivia/mobile/photoTasks";
import { mobileRequest, reasonOf } from "@/lib/olivia/mobile/request";
import { deadlineBadge, selectListGroups, unsubmittedNotice } from "@/lib/olivia/mobile/selectList";
import { formatSeoulDeadline } from "@/lib/person-select/date";
import MobileBottomSheet from "./MobileBottomSheet";
import { ConfirmCard } from "./MobileConfirmSheet";
import type { EventRow } from "./MobilePersonSelect";
import { useMobileWorkerState } from "./MobileWorkerDots";
import ui from "./MobileUi.module.css";

type Person = { id: string; display_name: string; group_label: string | null; submitted_at: string | null };
type RowState = { note?: string; error?: string; notified?: boolean; starting?: boolean };

const kindLabel = (event: EventRow) => event.delivery_mode === "gallery" ? "행사 사진"
  : event.project_type === "school" ? "학생 사진 선택" : event.access_mode === "project_shared" ? "공용 사진 셀렉" : "개인별 사진 셀렉";
const linkOf = (event: EventRow) => {
  const path = event.delivery_mode === "gallery" ? `/e/${encodeURIComponent(event.slug)}`
    : event.access_mode === "project_shared" ? event.shared_token ? `/pick/shared/${event.shared_token}` : ""
      : `/pick/${encodeURIComponent(event.slug)}`;
  return path && `${window.location.origin}${path}`;
};

export default function MobileSelectList({ events, onOpen, onChanged }: { events: EventRow[]; onOpen: (id: string) => void; onChanged: () => Promise<void> }) {
  const { jobs } = usePhotoTaskJobs();
  const { nas } = useMobileWorkerState();
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [noticeEvent, setNoticeEvent] = useState<EventRow | null>(null);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [peopleError, setPeopleError] = useState("");
  const [inviting, setInviting] = useState<string | null>(null);
  const [sentIds, setSentIds] = useState<Set<string>>(new Set());
  const setRow = (id: string, row: RowState) => setRows((current) => ({ ...current, [id]: { ...current[id], note: undefined, error: undefined, ...row } }));

  const jobOf = (id: string) => jobs.find((job) => job.action === "PERSON_SELECT_RAW_MATCH" && (job.payload as { event_id?: string } | null)?.event_id === id);
  // 매칭이 끝나면 목록을 다시 읽어 끝난 날짜를 보여준다.
  const running = jobs.filter(({ action, status }) => action === "PERSON_SELECT_RAW_MATCH" && (status === "QUEUED" || status === "RUNNING")).map(({ id }) => id).join(",");
  const wasRunning = useRef("");
  useEffect(() => {
    if (wasRunning.current && wasRunning.current !== running) void onChanged();
    wasRunning.current = running;
  }, [onChanged, running]);

  const groups = selectListGroups(events);

  const copyLink = async (event: EventRow) => {
    const link = linkOf(event);
    if (!link) { setRow(event.id, { error: "공용 링크가 아직 없어요. 프로젝트를 열어 확인해 주세요." }); return; }
    try { await navigator.clipboard.writeText(link); setRow(event.id, { note: "링크를 복사했어요" }); }
    catch { setRow(event.id, { error: `복사하지 못했어요. 주소를 길게 눌러 복사해 주세요. ${link}` }); }
  };
  /** 휴대폰 공유 창으로 보낸다. 실제로 공유했을 때만 '보냄'으로 바꾼다. */
  const shareNotice = async (event: EventRow, names: string[]) => {
    const link = linkOf(event);
    if (!link) { setRow(event.id, { error: "공용 링크가 아직 없어요. 프로젝트를 열어 확인해 주세요." }); return; }
    const text = unsubmittedNotice({ title: event.title, deadline: formatSeoulDeadline(event.deadline_at), link, names });
    try {
      if (typeof navigator.share === "function") { await navigator.share({ text }); setRow(event.id, { notified: true }); }
      else { await navigator.clipboard.writeText(text); setRow(event.id, { note: "안내문을 복사했어요. 문자나 카톡에 붙여 넣어 보내 주세요." }); }
      setNoticeEvent(null);
    } catch (cause) {
      if ((cause as Error)?.name !== "AbortError") setRow(event.id, { error: "안내문을 보내지 못했어요. 링크 복사를 이용해 주세요." });
    }
  };
  const loadPeople = async (event: EventRow) => {
    setPeople(null); setPeopleError(""); setSentIds(new Set());
    try {
      const payload = await mobileRequest<{ people?: Person[] }>(`/api/person-select/${encodeURIComponent(event.id)}`, {}, "미제출자를 불러오지 못했어요.");
      setPeople((payload.people ?? []).filter(({ submitted_at }) => !submitted_at));
    } catch (cause) { setPeopleError(reasonOf(cause)); }
  };
  const notify = (event: EventRow) => {
    if (event.access_mode === "project_shared") { void shareNotice(event, []); return; }
    setNoticeEvent(event);
    void loadPeople(event);
  };
  const startRaw = async (event: EventRow) => {
    if (nas === "bad") { setRow(event.id, { error: NAS_BLOCKED_TEXT }); return; }
    setRow(event.id, { starting: true });
    try {
      await mobileRequest("/api/remote-jobs", { method: "POST", body: { action: "PERSON_SELECT_RAW_MATCH", payload: { event_id: event.id, mode: "copy", source: "submitted" } } }, "RAW 매칭을 시작하지 못했어요.");
      window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
      setRow(event.id, { note: "RAW 매칭을 맡겼어요" });
    } catch (cause) { setRow(event.id, { error: reasonOf(cause) }); }
    finally { setRows((current) => ({ ...current, [event.id]: { ...current[event.id], starting: false } })); }
  };

  const progressText = (event: EventRow) => event.access_mode === "project_shared"
    ? event.shared_submitted_at ? "제출했어요" : "아직 제출하지 않았어요"
    : `제출 ${event.submitted_count} / ${event.people_count}명 · 미제출 ${event.people_count - event.submitted_count}명`;

  const openCard = (event: EventRow) => {
    const badge = deadlineBadge(event.deadline_at);
    const row = rows[event.id] ?? {};
    const gallery = event.delivery_mode === "gallery";
    const percent = event.people_count ? Math.round(event.submitted_count / event.people_count * 100) : 0;
    return <article key={event.id} className={ui.card}>
      <button type="button" className={ui.rowOpen} aria-label={`${event.title} 열기`} onClick={() => onOpen(event.id)}>
        <span className={ui.cardText} style={{ flex: 1 }}><strong>{event.title}</strong><span>{kindLabel(event)}</span></span>
        <span className={ui.badge} data-tone={badge.urgent ? "warn" : undefined}>{badge.text}</span><ChevronRight size={18} />
      </button>
      {gallery ? null : <div className={ui.cardText}><span>{progressText(event)}</span>
        {event.access_mode === "project_shared" ? null : <span className={ui.bar} role="progressbar" aria-label={`${event.title} 제출률`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{ width: `${percent}%` }} /></span>}
      </div>}
      {row.error ? <p className={ui.error} role="alert">{row.error}</p> : row.note ? <p className={ui.hint} role="status">{row.note}</p> : null}
      <div className={ui.actions}>
        {gallery ? null : <button type="button" className={row.notified ? ui.button : ui.buttonMain} data-done={row.notified || undefined} onClick={() => notify(event)}>{row.notified ? "✓ 알림 보냄" : "미제출자 알림"}</button>}
        <button type="button" className={ui.button} onClick={() => void copyLink(event)}>링크 복사</button>
      </div>
    </article>;
  };

  const doneCard = (event: EventRow) => {
    const row = rows[event.id] ?? {};
    const job = jobOf(event.id);
    const active = job && (job.status === "QUEUED" || job.status === "RUNNING");
    const failed = job?.status === "FAILED";
    const { current, total } = job?.progress ?? {};
    const counted = typeof current === "number" && Boolean(total);
    const matched = event.raw_matched_at ? new Date(event.raw_matched_at).toLocaleDateString("ko-KR", { month: "long", day: "numeric" }) : "";
    const jobText = (item: PhotoTaskJob) => [item.status === "QUEUED" ? "RAW 매칭 대기 중" : "RAW 매칭 중", "Mac Studio", counted ? `${current!.toLocaleString("ko-KR")} / ${total!.toLocaleString("ko-KR")}장` : item.progress?.stage ? STAGE_LABEL[item.progress.stage] : ""].filter(Boolean).join(" · ");
    return <ConfirmCard key={event.id} title={event.title} tone={failed ? "fail" : undefined} error={row.error}
      detail={active ? jobText(job) : failed ? `RAW 매칭 실패 · ${photoFailureReason(job.error || job.message)}` : matched ? `✓ ${matched} RAW 매칭 끝남` : row.note || `${kindLabel(event)} · ${progressText(event)}`}
      actions={<>
        {active ? null : <button type="button" className={matched && !failed ? ui.button : ui.buttonMain} disabled={row.starting} onClick={() => void startRaw(event)}>{row.starting ? "시작하는 중…" : failed ? "다시 하기" : matched ? "RAW 매칭 다시" : "RAW 매칭 시작"}</button>}
        <button type="button" className={ui.button} onClick={() => onOpen(event.id)}>선택 보기</button>
      </>}>
      {active ? <span className={ui.bar} data-waiting={!counted || undefined} role="progressbar" aria-label={`${event.title} RAW 매칭`} aria-valuemin={0} aria-valuemax={total} aria-valuenow={counted ? current : undefined}><i style={counted ? { width: `${Math.min(100, Math.round(current! / total! * 100))}%` } : undefined} /></span> : null}
    </ConfirmCard>;
  };

  const closeNotice = useRef(() => setNoticeEvent(null)).current;
  return <>
    <section className={ui.section}>
      <h2>진행 중<b>{groups.open.length || ""}</b></h2>
      {groups.open.length ? groups.open.map(openCard) : <p className={ui.hint}>진행 중인 셀렉이 없어요</p>}
    </section>
    {groups.done.length ? <section className={ui.section}><h2>선택 끝남<b>{groups.done.length}</b></h2>{groups.done.map(doneCard)}</section> : null}
    {groups.rest.length ? <details className={ui.fold}>
      <summary>준비 중·지난 프로젝트<b>{groups.rest.length}</b><ChevronRight size={18} aria-hidden="true" /></summary>
      <div className={ui.rows}>{groups.rest.map((event) => <button type="button" key={event.id} className={ui.row} onClick={() => onOpen(event.id)}>
        <span className={ui.rowText}>{event.title}<small>{kindLabel(event)} · {event.status === "draft" ? "준비 중" : event.raw_matched_at ? "RAW 매칭 끝남" : "종료"}</small></span><ChevronRight size={18} />
      </button>)}</div>
    </details> : null}

    <MobileBottomSheet open={Boolean(noticeEvent)} title="미제출자 알림" description={noticeEvent?.title} onClose={closeNotice}>
      {noticeEvent ? <div className={ui.sheetBody}>
        {peopleError ? <><p className={ui.error} role="alert">{peopleError}</p><button type="button" className={ui.button} onClick={() => void loadPeople(noticeEvent)}>다시 불러오기</button></>
          : !people ? <p className={ui.empty} role="status">미제출자를 불러오는 중이에요</p>
            : !people.length ? <p className={ui.empty}>모두 제출했어요</p> : <>
              <button type="button" className={ui.buttonMain} onClick={() => void shareNotice(noticeEvent, people.map(({ display_name }) => display_name))}>미제출 {people.length}명 안내문 보내기</button>
              <p className={ui.hint}>카톡이나 문자로 한 번에 보내요. 개인 비밀번호는 넣지 않아요.</p>
              <div className={ui.rows}>{people.map((person) => <div key={person.id} className={ui.row}>
                <span className={ui.rowText}>{person.display_name}{person.group_label ? <small>{person.group_label}</small> : null}</span>
                <button type="button" className={ui.button} data-done={sentIds.has(person.id) || undefined} onClick={() => setInviting(person.id)}>{sentIds.has(person.id) ? "✓ 보냄" : "따로 보내기"}</button>
              </div>)}</div>
            </>}
      </div> : null}
    </MobileBottomSheet>
    {noticeEvent && inviting && people ? <PersonInvitationDialog eventId={noticeEvent.id} people={people} initialPersonId={inviting} onClose={() => setInviting(null)}
      onSent={(personId) => { setSentIds((current) => new Set(current).add(personId)); setRow(noticeEvent.id, { notified: true }); }} /> : null}
  </>;
}
