"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Building2, Camera, ChevronRight, FileText, FolderOpen, LayoutGrid, Mail, Settings } from "lucide-react";
import { useHomeDashboardData } from "@/components/dashboard/HomeDashboardData";
import { useOliviaRuntimeStatus } from "@/components/olivia-os/OliviaRuntimeStatusProvider";
import { usePhotoProjectNotifications } from "@/components/photo-storage/PhotoProjectNotificationProvider";
import type { MobilePrimaryView } from "@/lib/olivia/mobile/navigation";
import { mobileRequest } from "@/lib/olivia/mobile/request";
import { isPhotoProjectActive } from "@/lib/photo-storage/notificationPolicy";
import { refreshSharedPhotoWorkerStatus } from "@/lib/remote-jobs/useSharedPhotoWorkerStatus";
import type { MobileDocumentsSection } from "./MobileDocuments";
import MobileSelfCheck from "./MobileSelfCheck";
import { useMobileWorkerState } from "./MobileWorkerDots";
import ui from "./MobileUi.module.css";

/** NAS가 끊겼을 때 다시 붙이는 방법과 [다시 확인]. 더보기와 사진 작업이 함께 쓴다. */
export function MobileNasHelp() {
  const { mac, nas } = useMobileWorkerState();
  const [state, setState] = useState<"idle" | "checking" | "checked">("idle");
  if (mac !== "bad" && nas !== "bad") return null;
  const check = async () => {
    setState("checking");
    await refreshSharedPhotoWorkerStatus({ fresh: true });
    setState("checked");
  };
  return <div className={ui.card} data-tone="warn">
    <div className={ui.cardText}><span style={{ color: "inherit" }}>{mac === "bad"
      ? "맥스튜디오가 응답하지 않아요. 켜져 있는지 확인해 주세요. 지금은 사진 작업을 할 수 없어요."
      : "맥스튜디오 Finder에서 BackUp(RAID)를 연결하면 사진 작업을 다시 할 수 있어요"}</span></div>
    <button type="button" className={ui.button} disabled={state === "checking"} onClick={() => void check()}>{state === "checking" ? "확인하는 중…" : "다시 확인"}</button>
    {state === "checked" ? <p className={ui.hint} role="status">방금 확인했어요. 아직 연결되지 않았어요.</p> : null}
  </div>;
}

type MenuItem = { label: string; count?: string; icon: ReactNode; onClick: () => void };

export default function MobileMore({ onNavigate, onOpenDocuments }: { onNavigate: (view: MobilePrimaryView) => void; onOpenDocuments: (section: MobileDocumentsSection) => void }) {
  const { mac, nas, macText, nasText } = useMobileWorkerState();
  const { data } = useHomeDashboardData();
  const { data: panel } = useOliviaRuntimeStatus();
  const selfCheck = panel?.diagnostics.selfCheck;
  const { projects } = usePhotoProjectNotifications();
  const [activeClients, setActiveClients] = useState(0);
  const [waitingDocuments, setWaitingDocuments] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    Promise.all([
      mobileRequest<{ clients?: Array<{ active_run?: { status?: string | null } | null }> }>("/api/clients?scope=list"),
      mobileRequest<{ mock?: boolean; approvals?: Array<{ related_type?: string | null; approval_type?: string | null }> }>("/api/agent/approvals?status=pending"),
    ]).then(([clients, approvals]) => {
      if (!active) return;
      setActiveClients((clients.clients ?? []).filter(({ active_run }) => active_run && active_run.status !== "completed").length);
      setWaitingDocuments(approvals.mock ? 0 : (approvals.approvals ?? []).filter(({ related_type, approval_type }) => /quote|contract|conti|document/.test(`${related_type} ${approval_type}`)).length);
    }).catch(() => { if (active) setError("고객과 문서의 건수를 불러오지 못했어요."); });
    return () => { active = false; };
  }, []);

  const working = Math.max(projects.filter(isPhotoProjectActive).length, (panel?.progress ?? []).filter(({ remoteJob }) => remoteJob && ["QUEUED", "RUNNING"].includes(remoteJob.status)).length);
  const mails = data?.mailing?.pending?.length ?? 0;
  const groups: Array<{ title: string; items: MenuItem[] }> = [
    { title: "고객·문서", items: [
      { label: "고객", count: activeClients ? `진행 중 ${activeClients}건` : undefined, icon: <Building2 size={20} />, onClick: () => onNavigate("clients") },
      { label: "문서", count: waitingDocuments ? `승인 대기 ${waitingDocuments}` : undefined, icon: <FileText size={20} />, onClick: () => onOpenDocuments("quote-contract") },
      { label: "메일 발송", count: mails ? String(mails) : undefined, icon: <Mail size={20} />, onClick: () => onNavigate("mail") },
    ] },
    { title: "사진", items: [
      { label: "사진 작업", count: working ? `${working}개 진행` : undefined, icon: <Camera size={20} />, onClick: () => onNavigate("photo-workspace") },
      { label: "폴더 보기", icon: <FolderOpen size={20} />, onClick: () => window.location.assign("/remote-files") },
    ] },
  ];

  return <section className={ui.page} aria-label="더보기">
    <header className={ui.top}><h1>더보기</h1></header>
    {selfCheck ? <MobileSelfCheck report={selfCheck} /> : <>
      <div className={ui.rows}>
        <div className={ui.row}><i className={ui.dot} data-tone={mac} /><span className={ui.rowText}>Mac Studio</span><span className={ui.rowEnd}>{macText}</span></div>
        <div className={ui.row}><i className={ui.dot} data-tone={nas} /><span className={ui.rowText}>NAS · BackUp(RAID)</span><span className={ui.rowEnd}>{nasText}</span></div>
      </div>
      <MobileNasHelp />
    </>}
    {error ? <p className={ui.error} role="alert">{error}</p> : null}
    {groups.map((group) => <section key={group.title} className={ui.section}>
      <h2>{group.title}</h2>
      <div className={ui.rows}>{group.items.map((item) => (
        <button type="button" key={item.label} className={ui.row} onClick={item.onClick}>{item.icon}<span className={ui.rowText}>{item.label}</span>{item.count ? <span className={ui.count}>{item.count}</span> : null}<ChevronRight size={18} /></button>
      ))}</div>
    </section>)}
    <section className={ui.section}>
      <h2>기타</h2>
      <div className={ui.rows}>
        <button type="button" className={ui.row} onClick={() => onNavigate("all-apps")}><LayoutGrid size={20} /><span className={ui.rowText}>전체 기능</span><ChevronRight size={18} /></button>
        <button type="button" className={ui.row} onClick={() => onNavigate("settings")}><Settings size={20} /><span className={ui.rowText}>설정<small>올리비아 기억 · 파일 저장소 연결</small></span><ChevronRight size={18} /></button>
      </div>
    </section>
  </section>;
}
