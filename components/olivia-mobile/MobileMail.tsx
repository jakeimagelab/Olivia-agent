"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { useHomeDashboardData } from "@/components/dashboard/HomeDashboardData";
import { mailRowKey, setHomeRowHidden } from "@/components/olivia-os/useHomeConfirmActions";
import { HOLD_MS, holdAction } from "@/lib/olivia/mobile/heldActions";
import { mobileRequest, reasonOf } from "@/lib/olivia/mobile/request";
import { MobileUndoStrip, showUndo, updateUndo } from "./MobileUndo";
import { relativeDay } from "./MobileConfirmSheet";
import { useMobileConfirm, type PendingMail } from "./useMobileConfirm";
import ui from "./MobileUi.module.css";

type MailDetail = { id: string; subject?: string | null; body?: string | null; to_email?: string | null; contact_name?: string | null };

function MailCard({ mail, open, error, onToggle, onSend, onSkip }: { mail: PendingMail; open: boolean; error?: string; onToggle: () => void; onSend: (detail: MailDetail) => void; onSkip: () => void }) {
  const [detail, setDetail] = useState<MailDetail | null>(null);
  const [loadError, setLoadError] = useState("");
  const load = useCallback(() => {
    setLoadError("");
    mobileRequest<{ items?: MailDetail[] }>(`/api/mailing?id=${encodeURIComponent(mail.id)}`, {}, "메일을 불러오지 못했어요.")
      .then(({ items }) => { if (items?.[0]) setDetail(items[0]); else setLoadError("메일을 찾지 못했어요."); })
      .catch((cause) => setLoadError(reasonOf(cause)));
  }, [mail.id]);
  useEffect(() => { if (open && !detail) load(); }, [detail, load, open]);
  const name = mail.hospital_name || "받는 곳 미정";
  return <article className={ui.card}>
    <div className={ui.cardHead}>
      <div className={ui.cardText}><strong>{name}</strong><span>{detail?.subject || (mail.status === "ready" ? "보낼 준비됨" : "작성 중")}</span></div>
      <time className={ui.when}>{relativeDay(mail.created_at)}</time>
    </div>
    {open ? <>
      {loadError ? <p className={ui.error} role="alert">{loadError}</p> : !detail ? <p className={ui.hint} role="status">메일을 불러오는 중이에요</p> : <div className={ui.cardText}>
        <span>받는 사람 {detail.to_email || "주소가 없어요"}</span>
        <span style={{ whiteSpace: "pre-line", color: "inherit" }}>{detail.body}</span>
      </div>}
      {detail && !detail.to_email ? <p className={ui.hint}>받는 주소는 PC의 메일 발송 화면에서 넣을 수 있어요.</p> : null}
    </> : null}
    {error ? <p className={ui.error} role="alert">{error}</p> : null}
    <div className={ui.actions}>
      {open ? <button type="button" className={ui.buttonMain} disabled={!detail?.to_email} onClick={() => detail && onSend(detail)}>보내기</button> : <button type="button" className={ui.buttonMain} aria-expanded={false} onClick={onToggle}>열기</button>}
      <button type="button" className={ui.button} onClick={onSkip}>안 보냄</button>
      {open ? <button type="button" className={ui.button} aria-expanded onClick={onToggle}>접기</button> : null}
    </div>
  </article>;
}

export default function MobileMail({ initialId, onBack }: { initialId?: string; onBack: () => void }) {
  const confirm = useMobileConfirm();
  const { refresh } = useHomeDashboardData();
  const [openId, setOpenId] = useState(initialId ?? "");
  const send = async (mail: PendingMail, detail: MailDetail) => {
    const key = mailRowKey(mail.id);
    const name = mail.hospital_name || detail.to_email!;
    setHomeRowHidden(key, true);
    const held = holdAction(() => mobileRequest("/api/mailing/send", { method: "POST", body: { id: mail.id }, keepalive: true }, "메일을 보내지 못했어요."));
    const notice = showUndo(`${name} — ${HOLD_MS / 1000}초 뒤에 보내요`, () => {
      if (!held.cancel()) throw new Error("이미 보내서 되돌릴 수 없어요.");
      setHomeRowHidden(key, false);
    });
    try {
      if (await held.finished === "canceled") return;
      updateUndo(notice, `✓ ${name}에 보냈어요`);
      await refresh();
    } catch (cause) {
      setHomeRowHidden(key, false, reasonOf(cause));
      updateUndo(notice, `${name} — 보내지 못했어요`);
    }
  };
  return <section className={ui.page} aria-label="메일 발송">
    <header className={ui.top}><button type="button" className={ui.back} onClick={onBack} aria-label="뒤로"><ChevronLeft size={24} /></button><h1>메일 발송</h1></header>
    {confirm.scheduleState === "loading" ? <p className={ui.empty} role="status">보낼 메일을 불러오는 중이에요</p>
      : confirm.scheduleState === "error" ? <div className={ui.card} data-tone="fail"><p className={ui.error} role="alert">보낼 메일을 불러오지 못했어요.</p><button type="button" className={ui.button} onClick={confirm.refresh}>다시 불러오기</button></div>
        : !confirm.mailing.length ? <p className={ui.empty}>보낼 메일이 없어요</p> : null}
    {confirm.mailing.map((mail) => <MailCard key={mail.id} mail={mail} open={openId === mail.id} error={confirm.rows.errors[mailRowKey(mail.id)]}
      onToggle={() => setOpenId(openId === mail.id ? "" : mail.id)} onSend={(detail) => void send(mail, detail)} onSkip={() => void confirm.skipMail(mail)} />)}
    <MobileUndoStrip dock />
  </section>;
}
