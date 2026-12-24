"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { readApiResponse } from "@/lib/http/apiResponse";
import type { PersonSelectAdminData } from "@/lib/person-select/adminData";
import {
  adminMarkKey, isAdminMarkSelected, overlayAdminMarkEdits, PERSON_SELECT_ADMIN_MARK_LIMIT, type AdminMarkEdit,
} from "@/lib/person-select/adminMarks";

const SAVE_DELAY_MS = 600;

function saveRequest(eventId: string, edits: readonly AdminMarkEdit[], keepalive = false) {
  return fetch(`/api/person-select/${eventId}/marks`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    keepalive,
    body: JSON.stringify({ marks: edits.map((edit) => ({
      ownerId: edit.ownerId, imageId: edit.imageId, rating: edit.rating, colorLabel: edit.colorLabel,
      memo: edit.memo, retouchKeys: edit.retouchKeys,
    })) }),
  });
}

function customerRequest(data: PersonSelectAdminData, { ownerId, imageId }: AdminMarkEdit) {
  const choice = data.people.find((person) => person.id === ownerId)?.choices.find((item) => item.image_id === imageId);
  if (choice) return { memo: choice.memo, retouchKeys: choice.retouch_keys };
  const reviewer = data.shared?.reviewers.find((item) => item.id === ownerId);
  const item = [...reviewer?.draft?.items ?? [], ...reviewer?.selection?.items ?? []].find((entry) => entry.image_id === imageId);
  return item ? { memo: item.memo } : null;
}

/** 관리자가 고친 선택·별점·컬러를 바로 보여 주고, 잠깐 모아 순서대로 저장한다. */
export function usePersonSelectAdminMarks({ eventId, data, load, onMessage }: {
  eventId: string;
  data: PersonSelectAdminData | null;
  load: (options?: { preserveAssignments?: boolean }) => Promise<void>;
  onMessage: (message: string) => void;
}) {
  const [edits, setEdits] = useState<ReadonlyMap<string, AdminMarkEdit>>(() => new Map());
  const queueRef = useRef(new Map<string, AdminMarkEdit>());
  const requestsRef = useRef(new Map<string, NonNullable<ReturnType<typeof customerRequest>>>());
  const timerRef = useRef<number | null>(null);
  const drainRef = useRef<Promise<boolean> | null>(null);
  const activeEventRef = useRef(eventId);
  const viewed = useMemo(() => data && overlayAdminMarkEdits(data, [...edits.values()]), [data, edits]);
  const viewedRef = useRef(viewed);
  useEffect(() => { viewedRef.current = viewed; }, [viewed]);

  /** 그사이 다시 고친 사진은 남기고, 넘겨받은 바로 그 수정만 화면에서 걷어낸다. */
  const settle = useCallback((done: readonly AdminMarkEdit[]) => {
    setEdits((current) => {
      const next = new Map(current);
      for (const edit of done) if (next.get(adminMarkKey(edit)) === edit) next.delete(adminMarkKey(edit));
      return next;
    });
  }, []);

  const drain = useCallback(async () => {
    const saved: AdminMarkEdit[] = [];
    let ok = true;
    while (queueRef.current.size && activeEventRef.current === eventId) {
      const batch = [...queueRef.current.values()].slice(0, PERSON_SELECT_ADMIN_MARK_LIMIT);
      for (const edit of batch) queueRef.current.delete(adminMarkKey(edit));
      try {
        const body = await readApiResponse<{ ok: true; notices: string[] }>(await saveRequest(eventId, batch), "선택 수정");
        saved.push(...batch);
        if (body.notices.length) onMessage(body.notices.join(" "));
      } catch (error) {
        ok = false;
        settle(batch);
        onMessage(`${batch.length}장의 수정을 저장하지 못해 되돌렸습니다. ${error instanceof Error ? error.message : ""}`.trim());
      }
    }
    if (saved.length && activeEventRef.current === eventId) {
      // 저장 뒤에 새로 읽은 목록이 도착해야 화면이 잠깐 옛 값으로 돌아가지 않는다.
      await load({ preserveAssignments: true }).then(() => settle(saved)).catch(() => undefined);
    }
    return ok;
  }, [eventId, load, onMessage, settle]);

  /** 남은 수정을 모두 저장한다. 하나라도 실패하면 false. */
  const flush = useCallback(async () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    let ok = true;
    while (drainRef.current || queueRef.current.size) {
      drainRef.current ??= drain().finally(() => { drainRef.current = null; });
      ok = await drainRef.current && ok;
      if (activeEventRef.current !== eventId) break;
    }
    return ok;
  }, [drain, eventId]);

  const apply = useCallback((changes: readonly AdminMarkEdit[]) => {
    if (!changes.length) return;
    const stamped = changes.map((change): AdminMarkEdit => {
      const key = adminMarkKey(change);
      const existing = viewedRef.current ? customerRequest(viewedRef.current, change) : null;
      if (!isAdminMarkSelected(change)) {
        if (existing) requestsRef.current.set(key, existing);
        return { ...change };
      }
      return { ...change, ...(existing ? {} : requestsRef.current.get(key)) };
    });
    for (const edit of stamped) queueRef.current.set(adminMarkKey(edit), edit);
    setEdits((current) => new Map([...current, ...stamped.map((edit) => [adminMarkKey(edit), edit] as const)]));
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => void flush(), SAVE_DELAY_MS);
  }, [flush]);

  useEffect(() => {
    activeEventRef.current = eventId;
    const queue = queueRef.current;
    const requests = requestsRef.current;
    // 창을 닫거나 다른 프로젝트로 가도 방금 고친 내용은 보낸다.
    const sendRest = () => {
      const rest = [...queue.values()];
      queue.clear();
      for (let index = 0; index < rest.length; index += PERSON_SELECT_ADMIN_MARK_LIMIT) {
        void saveRequest(eventId, rest.slice(index, index + PERSON_SELECT_ADMIN_MARK_LIMIT), true).catch(() => undefined);
      }
    };
    window.addEventListener("pagehide", sendRest);
    return () => {
      window.removeEventListener("pagehide", sendRest);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
      activeEventRef.current = "";
      sendRest();
      requests.clear();
      setEdits(new Map());
    };
  }, [eventId]);

  return { data: viewed, apply, flush, saving: edits.size > 0 };
}
