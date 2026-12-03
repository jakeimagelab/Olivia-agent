/* eslint-disable @next/next/no-img-element -- Gallery previews use private signed URLs. */
"use client";

import { useId, useMemo, useState } from "react";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";
import { readApiResponse } from "@/lib/http/apiResponse";
import type { PersonSelectAdminDeliveryItem, PersonSelectAdminPerson } from "@/lib/person-select/adminPerson";
import { galleryPhotoOwnerIds, isGalleryPersonalKind } from "@/lib/person-select/gallery";

type Attendee = Pick<PersonSelectAdminPerson, "id" | "display_name" | "group_label">;

function attendeeLabel(person: Attendee) {
  return person.group_label ? `${person.display_name} · ${person.group_label}` : person.display_name;
}

function PhotoOwners({ eventId, photo, attendees, busy, onSaved, onBusy }: {
  eventId: string;
  photo: PersonSelectAdminDeliveryItem;
  attendees: readonly Attendee[];
  busy: boolean;
  onSaved: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const attendeeSelectId = useId();
  const [saved, setSaved] = useState(() => {
    const ids = galleryPhotoOwnerIds(photo);
    const primary = photo.person_id;
    return {
      ids: primary && ids.includes(primary) ? [primary, ...ids.filter((id) => id !== primary)] : ids,
      updatedAt: photo.updated_at ?? null,
    };
  });
  const [owners, setOwners] = useState(saved.ids);
  const [error, setError] = useState("");
  const peopleById = new Map(attendees.map((person) => [person.id, person]));
  const available = attendees.filter((person) => !owners.includes(person.id));
  const changed = owners.length !== saved.ids.length || owners.some((id, index) => id !== saved.ids[index]);
  const mustKeepOwner = photo.delivery_kind === "closeup";

  async function save() {
    setError("");
    onBusy(true);
    try {
      const response = await fetch(`/api/person-select/${eventId}/deliveries/${photo.id}/assign`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownerIds: owners, expectedUpdatedAt: saved.updatedAt }),
      });
      const result = await readApiResponse<{ ownerIds: string[]; updatedAt: string }>(response, "사진 배정");
      setSaved({ ids: result.ownerIds, updatedAt: result.updatedAt });
      setOwners(result.ownerIds);
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "사진 배정을 저장하지 못했습니다.");
    } finally {
      onBusy(false);
    }
  }

  return <>
    {photo.preview_url ? <img className={styles.galleryAssignmentPreview} src={photo.preview_url} alt={photo.display_name} /> :
      <p className={styles.summary}>미리보기를 표시할 수 없습니다.</p>}
    <div className={styles.field}>
      <label htmlFor={attendeeSelectId}>참석자 지정</label>
      <select id={attendeeSelectId} className={styles.select} value="" disabled={busy || !available.length} onChange={(e) => {
        const id = e.currentTarget.value;
        if (id) setOwners((current) => [...current, id]);
      }}>
        <option value="">참석자 선택</option>
        {available.map((person) => <option key={person.id} value={person.id}>{attendeeLabel(person)}</option>)}
      </select>
    </div>
    {owners.length ? <ul className={styles.galleryOwnerList} aria-label="배정된 참석자">
      {owners.map((id) => {
        const person = peopleById.get(id);
        const label = person ? attendeeLabel(person) : "명단에서 삭제된 참석자";
        return <li key={id}>
          <span>{label}</span>
          <button type="button" className={styles.secondary} aria-label={`${label} 배정 제거`}
            disabled={busy || (mustKeepOwner && owners.length === 1)} onClick={() => setOwners((current) => current.filter((owner) => owner !== id))}>제거</button>
        </li>;
      })}
    </ul> : <p className={styles.summary}>{changed ? "저장하면 미배정으로 바뀝니다." : "미배정 · 직원만 볼 수 있습니다."}</p>}
    <div className={styles.gallerySettingActions}>
      <button type="button" className={styles.secondary} disabled={busy || !changed || (mustKeepOwner && !owners.length)} onClick={() => void save()}>
        {busy ? "저장 중" : "배정 저장"}
      </button>
    </div>
    {error ? <p className={styles.warning} role="alert">{error}</p> : null}
  </>;
}

export function PersonSelectGalleryPhotoAssignments({ eventId, people, unassigned = [], onReload }: {
  eventId: string;
  people: readonly PersonSelectAdminPerson[];
  unassigned?: readonly PersonSelectAdminDeliveryItem[];
  onReload: () => Promise<void>;
}) {
  const photoSelectId = useId();
  const [photoId, setPhotoId] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const assigned = useMemo(() => {
    const unique = new Map<string, PersonSelectAdminDeliveryItem>();
    for (const person of people) {
      for (const photo of person.deliveries ?? []) if (isGalleryPersonalKind(photo.delivery_kind)) unique.set(photo.id, photo);
    }
    return [...unique.values()].sort((a, b) => a.display_name.localeCompare(b.display_name, "ko"));
  }, [people]);
  const attendees = useMemo(() => [...people].sort((a, b) => attendeeLabel(a).localeCompare(attendeeLabel(b), "ko")), [people]);
  const selected = unassigned.find((photo) => photo.id === photoId) ?? assigned.find((photo) => photo.id === photoId);
  const photoOptions = (photos: readonly PersonSelectAdminDeliveryItem[]) => photos.map((photo) =>
    <option key={photo.id} value={photo.id}>{photo.source_path ?? photo.display_name}</option>);

  if (!unassigned.length && !assigned.length) return null;
  return <section className={styles.gallerySettingSection} aria-label="개인 사진 배정">
    <h3>개인 사진 배정</h3>
    <div className={styles.field}>
      <label htmlFor={photoSelectId}>사진 선택 · 미배정 {unassigned.length.toLocaleString()}장</label>
      <select id={photoSelectId} className={styles.select} value={selected?.id ?? ""} disabled={saving} onChange={(e) => { setPhotoId(e.currentTarget.value); setFeedback(""); }}>
        <option value="">사진 선택</option>
        {unassigned.length ? <optgroup label="미배정">{photoOptions(unassigned)}</optgroup> : null}
        {assigned.length ? <optgroup label="배정됨">{photoOptions(assigned)}</optgroup> : null}
      </select>
    </div>
    {selected ? <PhotoOwners key={`${selected.id}:${selected.updated_at ?? ""}`} eventId={eventId} photo={selected} attendees={attendees}
      busy={saving} onBusy={(busy) => { setSaving(busy); if (busy) setFeedback(""); }} onSaved={() => {
        setFeedback("사진 배정을 저장했습니다.");
        void onReload().catch(() => setFeedback("배정을 저장했습니다. 목록을 갱신하려면 새로고침해 주세요."));
      }} /> : null}
    {feedback ? <p className={styles.result} role="status">{feedback}</p> : null}
  </section>;
}
