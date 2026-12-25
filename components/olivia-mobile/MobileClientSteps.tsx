"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import { useOliviaRuntimeStatus } from "@/components/olivia-os/OliviaRuntimeStatusProvider";
import { usePhotoProjectNotifications } from "@/components/photo-storage/PhotoProjectNotificationProvider";
import { photoWorkState } from "@/lib/olivia/desktop/photoWorkTracking";
import type { ClientStep } from "@/lib/olivia/mobile/clientChecklist";
import { NAS_BLOCKED_TEXT, photoFailureReason } from "@/lib/olivia/mobile/photoTasks";
import { mobileRequest, reasonOf } from "@/lib/olivia/mobile/request";
import { showUndo } from "./MobileUndo";
import { useMobileWorkerState } from "./MobileWorkerDots";
import ui from "./MobileUi.module.css";

const APPROVABLE = new Set(["READY", "DEFERRED", "MERGE_COMPLETED"]);

function stepDate(value?: string) {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" }) : "";
}

/** 고객 상세의 10줄 체크리스트. 지금 할 줄에서만 바로 진행하거나 끝낼 수 있다. */
export default function MobileClientSteps({ steps, workflowRunId, onChanged, onAsk, onOpen }: {
  steps: ClientStep[];
  workflowRunId: string;
  onChanged: () => Promise<unknown>;
  /** 아래 입력칸에 문장을 채운다. */
  onAsk: (text: string) => void;
  /** 이미 있는 문서·셀렉 화면을 여는 버튼. 없으면 undefined. */
  onOpen: Partial<Record<ClientStep["id"], { label: string; run: () => void }>>;
}) {
  const photo = usePhotoProjectNotifications();
  const { data: panel } = useOliviaRuntimeStatus();
  const { nas } = useMobileWorkerState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const project = photo.projects.find((item) => item.workflow_run_id === workflowRunId);

  const saveCheck = (key: string, done: boolean) => mobileRequest(`/api/workflow-runs/${encodeURIComponent(workflowRunId)}/checks`, { method: "PATCH", body: { key, done } }, "체크를 저장하지 못했어요.");
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true); setError("");
    try { await action(); await onChanged(); }
    catch (cause) { setError(reasonOf(cause)); }
    finally { setBusy(false); }
  };
  const finish = (step: ClientStep) => run(async () => {
    await saveCheck(step.manual!.key, true);
    showUndo(`${step.label} — 끝난 것으로 체크했어요`, async () => { await saveCheck(step.manual!.key, false); await onChanged(); });
  });
  const startPhoto = (retry: boolean) => {
    if (nas === "bad") { setError(NAS_BLOCKED_TEXT); return; }
    void run(() => retry ? photo.retry(project!.id) : photo.approve(project!.id));
  };

  const photoArea = () => {
    if (!project) return <p className={ui.hint}>이 촬영 건에 연결된 NAS 폴더가 아직 없어요</p>;
    const work = ["MERGE_COMPLETED"].includes(project.status) || project.status.startsWith("CLASSIFY") ? "분류" as const : "JPG정리" as const;
    if (APPROVABLE.has(project.status)) return <button type="button" className={ui.buttonMain} disabled={busy} onClick={() => startPhoto(false)}>{busy ? "처리 중…" : `${work} 진행`}</button>;
    const state = photoWorkState(work, project, panel?.progress, panel?.panelIssues);
    if (state.state === "done") return <p className={ui.hint}>✓ {work} 완료 · 결과를 확인했으면 체크해 주세요</p>;
    if (state.state === "failed") return <>
      <p className={ui.error} role="alert">{work} 실패 · {photoFailureReason(state.reason)}</p>
      <button type="button" className={ui.buttonMain} disabled={busy} onClick={() => startPhoto(true)}>{busy ? "처리 중…" : "다시 하기"}</button>
    </>;
    return <>
      <p className={ui.hint} role="status">{state.text}</p>
      <span className={ui.bar} data-waiting={state.percent === null || undefined} role="progressbar" aria-label={work} aria-valuemin={0} aria-valuemax={100} aria-valuenow={state.percent ?? undefined}><i style={state.percent === null ? undefined : { width: `${state.percent}%` }} /></span>
    </>;
  };

  const make: Partial<Record<ClientStep["id"], [string, string]>> = {
    quote: ["견적서 만들기", "견적서 만들어줘"], contract: ["계약서 만들기", "계약서 만들어줘"], conti: ["콘티 만들기", "콘티 만들어줘"],
  };
  const nowArea = (step: ClientStep) => {
    const open = onOpen[step.id];
    const start = make[step.id];
    return <>
      {step.id === "sort" ? photoArea() : step.hint ? <p className={ui.hint}>{step.hint}</p> : null}
      {error ? <p className={ui.error} role="alert">{error}</p> : null}
      {open || start || step.manual ? <div className={ui.actions}>
        {open ? <button type="button" className={ui.buttonMain} onClick={open.run}>{open.label}</button>
          : start ? <button type="button" className={ui.buttonMain} onClick={() => onAsk(start[1])}>{start[0]}</button> : null}
        {step.manual ? <button type="button" className={ui.button} disabled={busy} onClick={() => void finish(step)}>{step.manual.label}</button> : null}
      </div> : null}
    </>;
  };

  return <ol className={ui.steps} aria-label="촬영 건 체크리스트">{steps.map((step) => <li key={step.id} className={ui.step} data-state={step.state} aria-current={step.state === "now" ? "step" : undefined}>
    <div className={ui.stepLine}>
      <span className={ui.stepMark} aria-hidden="true">{step.state === "done" ? <Check size={14} strokeWidth={3} /> : null}</span>
      <span>{step.label}</span>
      {step.state === "done" ? <time>{stepDate(step.at) || "완료"}</time> : step.state === "now" ? <span className={ui.badge} data-tone="warn">지금</span> : null}
    </div>
    {step.state === "now" ? nowArea(step) : null}
  </li>)}</ol>;
}
