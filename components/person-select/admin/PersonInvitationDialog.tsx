"use client";

import { useEffect, useRef, useState } from "react";
import { Clipboard, Mail, Share2, X } from "lucide-react";
import { INVITATION_MESSAGE_LIMIT, invitationText, isInvitationAddress, type PersonInvitation } from "@/lib/person-select/invitation";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";

type Recipient = { id: string; display_name: string; group_label: string | null };
type Props = {
  eventId: string;
  people: Recipient[];
  initialPersonId?: string;
  onClose: () => void;
  /** 메일이 실제로 나갔을 때만 부른다. */
  onSent?: (personId: string) => void;
};

export function PersonInvitationDialog({ eventId, people, initialPersonId, onClose, onSent }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [personId, setPersonId] = useState(initialPersonId || people[0]?.id || "");
  const [sending, setSending] = useState(false);
  const current = people.find((person) => person.id === personId);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return <dialog ref={dialog} aria-labelledby="invitation-title" className={`${styles.pinDialog} ${styles.invitationDialog}`}
    onCancel={(event) => { event.preventDefault(); if (!sending) onClose(); }}
    onKeyDown={(event) => event.stopPropagation()}>
    <div className={styles.modalTop}>
      <div><p className={styles.eyebrow}>사진프로젝트</p><h2 id="invitation-title">개인별 전달</h2></div>
      <button type="button" className={styles.weak} aria-label="닫기" disabled={sending} onClick={onClose}><X size={20} /></button>
    </div>
    {people.length ? <div className={styles.field}>
      <label htmlFor="invite-person">받는 분</label>
      <select id="invite-person" className={styles.select} value={current?.id ?? ""} disabled={sending} onChange={(event) => setPersonId(event.target.value)}>
        {!current && <option value="" disabled>고객을 선택하세요</option>}
        {people.map((person, index) => <option key={person.id} value={person.id}>
          {index + 1}. {person.display_name}{person.group_label && ` · ${person.group_label}`}
        </option>)}
      </select>
    </div> : <p className={styles.summary}>개인별 사진을 먼저 올려 주세요.</p>}
    {current && <InvitationForm key={`${eventId}/${current.id}`} eventId={eventId} personId={current.id} sending={sending} setSending={setSending} onSent={onSent} />}
  </dialog>;
}

function InvitationForm({ eventId, personId, sending, setSending, onSent }: {
  eventId: string; personId: string; sending: boolean; setSending: (value: boolean) => void; onSent?: (personId: string) => void;
}) {
  const endpoint = `/api/person-select/${encodeURIComponent(eventId)}/people/${encodeURIComponent(personId)}/invitation`;
  const [invitation, setInvitation] = useState<PersonInvitation | null>(null);
  const [message, setMessage] = useState("");
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [retry, setRetry] = useState(0);
  const [step, setStep] = useState<"edit" | "confirm" | "sent" | "uncertain">("edit");
  const requestInFlight = useRef(false);
  const [manualCopy, setManualCopy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal: controller.signal });
        const body = await response.json();
        if (!response.ok || !body.ok || body.invitation?.personId !== personId) {
          throw new Error(body.error || "고객의 접속 정보를 확인하지 못했습니다.");
        }
        if (controller.signal.aborted) return;
        setMessage(body.invitation.message);
        setInvitation(body.invitation);
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "안내문을 불러오지 못했습니다.");
      }
    }
    void load();
    return () => controller.abort();
  }, [endpoint, personId, retry]);

  if (!invitation) return error ? <div role="alert" className={styles.warning}>{error}
    <button className={styles.weak} type="button" onClick={() => { setError(""); setRetry(retry + 1); }}>다시 확인</button>
  </div> : <p role="status" className={styles.summary}>접속 정보를 확인하고 있습니다.</p>;

  const text = invitationText(invitation, message);
  const to = email.trim();
  const editing = step === "edit";
  const hint = !message.trim() ? "안내 내용을 입력해 주세요."
    : !invitation.mailAvailable ? "메일 발송 설정이 필요합니다. 안내문은 복사할 수 있습니다."
      : !isInvitationAddress(to) ? (to ? "이메일 주소 한 개를 정확히 입력해 주세요." : "메일로 보내려면 받는 주소를 입력해 주세요.") : "";

  async function share(copy: boolean) {
    setStatus("");
    setError("");
    try {
      if (copy) {
        await navigator.clipboard.writeText(text);
        setStatus("모바일 링크와 PIN이 포함된 안내문을 복사했습니다.");
      } else {
        await navigator.share({ text });
      }
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") return;
      setManualCopy(true);
      setError("아래 안내문 전체를 선택해 복사해 주세요.");
    }
  }

  async function send(version: string) {
    if (hint || step !== "confirm" || requestInFlight.current) return;
    requestInFlight.current = true;
    setSending(true);
    setError("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to, version, message, confirmed: true }),
      });
      const body = await response.json();
      if (!response.ok || !body.ok) {
        setError(body.error || "메일을 보내지 못했습니다.");
        setStep(body.uncertain ? "uncertain" : "edit");
        return;
      }
      setStep("sent");
      onSent?.(personId);
    } catch {
      setStep("uncertain");
      setError("발송 결과를 확인하지 못했습니다. 다시 보내기 전에 보낸편지함을 확인해 주세요.");
    } finally {
      requestInFlight.current = false;
      setSending(false);
    }
  }

  return <>
    <div className={styles.inviteContent}>
      <div className={styles.field}>
        <label htmlFor="invite-message">안내 내용</label>
        <textarea id="invite-message" className={styles.textarea} rows={3} maxLength={INVITATION_MESSAGE_LIMIT}
          readOnly={!editing} value={message} onChange={(event) => { setMessage(event.target.value); setStatus(""); }} />
      </div>
      <div className={styles.inviteCredentials}>
        <span>모바일 접속 링크</span><strong>{invitation.link}</strong>
        <span>로그인 이름</span><strong>{invitation.loginName}</strong>
        <span>비밀번호(PIN)</span><strong>{invitation.pin}</strong>
        <p>링크를 열고 이름과 비밀번호를 입력한 뒤 ‘들어가기’를 눌러 주세요.</p>
        <p>{invitation.instructions}</p>
      </div>
      {manualCopy && <textarea aria-label="전체 안내문" readOnly className={styles.textarea} value={text} onFocus={(event) => event.target.select()} />}
      {editing ? <div className={styles.field}>
        <label htmlFor="invite-email">받는 이메일</label>
        <input className={styles.input} type="email" id="invite-email" autoComplete="off" placeholder="name@example.com"
          value={email} onChange={(event) => { setEmail(event.target.value); setStatus(""); setError(""); }} />
        {hint && <small className={styles.summary}>{hint}</small>}
      </div> : <div className={styles.inviteReview} aria-live="polite">
        <strong>{invitation.displayName} · {to}</strong>
        <span>{invitation.subject}</span>
        {step === "confirm" && <p>이 주소로 개인 PIN이 포함된 안내문을 보냅니다. 받는 분과 주소를 확인해 주세요.</p>}
        {step === "sent" && <p role="status">메일을 보냈습니다.</p>}
      </div>}
      {error ? <div role="alert" className={styles.warning}>{error}</div> : status && <p role="status" className={styles.summary}>{status}</p>}
    </div>
    <div className={`${styles.modalActions} ${styles.inviteActions}`}>
      {step === "confirm" ? <>
        <button className={styles.secondary} type="button" disabled={sending} onClick={() => setStep("edit")}>수정</button>
        <button className={styles.primary} type="button" disabled={sending} onClick={() => void send(invitation.version)}>{sending ? "발송 중" : "발송 확인"}</button>
      </> : <>
        <button className={styles.secondary} type="button" disabled={!message.trim()} onClick={() => void share(true)}><Clipboard size={15} />안내문 복사</button>
        {typeof navigator.share === "function" && <button className={styles.secondary} type="button" disabled={!message.trim()} onClick={() => void share(false)}><Share2 size={15} />공유</button>}
        {editing && <button className={styles.primary} type="button" disabled={!!hint}
          onClick={() => { setStatus(""); setError(""); setStep("confirm"); }}><Mail size={15} />메일 보내기</button>}
      </>}
    </div>
  </>;
}
