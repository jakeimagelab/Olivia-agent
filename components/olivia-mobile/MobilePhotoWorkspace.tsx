"use client";

import { useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { useOliviaRuntimeStatus } from "@/components/olivia-os/OliviaRuntimeStatusProvider";
import { folderName, operationLabel, persistDismissedJobIds, readDismissedJobIds, STAGE_LABEL } from "@/components/olivia-os/photoTaskLabels";
import { PHOTO_TASK_JOBS_CHANGED, usePhotoTaskJobs, type PhotoTaskJob } from "@/components/olivia-os/usePhotoTaskJobs";
import { usePhotoProjectNotifications } from "@/components/photo-storage/PhotoProjectNotificationProvider";
import { minutesLeft, NAS_BLOCKED_TEXT, photoFailureReason, type ProgressMark } from "@/lib/olivia/mobile/photoTasks";
import { mobileRequest, reasonOf } from "@/lib/olivia/mobile/request";
import { isPhotoProjectAwaitingAnswer } from "@/lib/photo-storage/notificationPolicy";
import { cancelPhotoJob } from "@/lib/remote-jobs/cancelPhotoJob";
import { MobileAskReply, useMobileAsk } from "./MobileAsk";
import { ConfirmCard, MobileConfirmList, relativeDay } from "./MobileConfirmSheet";
import { MobileInput, MobileInputDock } from "./MobileInput";
import { MobileNasHelp } from "./MobileMore";
import { MobileUndoStrip, showUndo } from "./MobileUndo";
import { MobileWorkerDots, useMobileWorkerState } from "./MobileWorkerDots";
import { useMobileConfirm } from "./useMobileConfirm";
import ui from "./MobileUi.module.css";

const FAILED_PROJECTS = new Set(["REVIEW_REQUIRED", "ERROR", "MERGE_FAILED", "COPY_FAILED", "CLASSIFY_FAILED"]);
const NEXT_STEP: Record<string, string> = { "JPG정리": "다음은 씬 분류", "분류": "다음은 고객 사진 셀렉", "RAW 매칭": "다음은 보정", "RAW 복사": "다음은 보정" };
const CHIPS = [["JPG정리", "JPG정리 해줘: "], ["RAW 매칭", "RAW 매칭 해줘: "], ["분류", "사진 분류 해줘: "]] as const;

const projectIdOf = (job: PhotoTaskJob) => (job.payload as { project_id?: string } | null | undefined)?.project_id;

export default function MobilePhotoWorkspace({ onBack, onSent: onOpenChat }: { onBack: () => void; onSent: () => void }) {
  const { jobs, updateJob } = usePhotoTaskJobs();
  const { projects, retry, complete, refresh: refreshProjects } = usePhotoProjectNotifications();
  const { data: panel } = useOliviaRuntimeStatus();
  const { nas } = useMobileWorkerState();
  const confirm = useMobileConfirm();
  const ask = useMobileAsk(() => window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED)));
  const [text, setText] = useState("");
  const [focusKey, setFocusKey] = useState(0);
  const [blocked, setBlocked] = useState(false);
  const [dismissed, setDismissed] = useState<string[]>(() => typeof window === "undefined" ? [] : readDismissedJobIds());
  const [states, setStates] = useState<Record<string, { busy?: boolean; done?: string; error?: string }>>({});
  const marks = useRef<Record<string, ProgressMark>>({});
  const setState = (id: string, state: { busy?: boolean; done?: string; error?: string }) => setStates((current) => ({ ...current, [id]: state }));

  const visible = jobs.filter(({ id }) => !dismissed.includes(id));
  const running = visible.filter(({ status }) => status === "QUEUED" || status === "RUNNING");
  const canceled = visible.filter(({ status }) => status === "CANCELED");
  const failedProjects = projects.filter((project) => FAILED_PROJECTS.has(project.status) && (isPhotoProjectAwaitingAnswer(project) || states[project.id]?.done));
  const failedProjectIds = new Set(failedProjects.map(({ id }) => id));
  const failedJobs = visible.filter((job) => job.status === "FAILED" && !failedProjectIds.has(projectIdOf(job) ?? ""));
  const recent = (panel?.recentActivity ?? []).filter(({ id, kind, level, detail }) => kind === "remote_job" && id.startsWith("recent-job:") && level !== "error" && !detail.includes("취소")).slice(0, 6);
  const failedCount = failedProjects.filter(({ id }) => !states[id]?.done).length + failedJobs.length;

  const dismissJob = (id: string) => {
    const next = [...readDismissedJobIds().filter((value) => value !== id), id];
    persistDismissedJobIds(next);
    setDismissed(next);
  };
  const cancel = async (job: PhotoTaskJob) => {
    setState(job.id, { busy: true });
    try {
      await cancelPhotoJob({ jobId: job.id });
      updateJob(job.id, (current) => current.status === "QUEUED" ? { ...current, status: "CANCELED" } : { ...current, cancel_requested_at: new Date().toISOString() });
      setState(job.id, {});
      window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
    } catch (error) { setState(job.id, { error: reasonOf(error) }); }
  };
  const retryProject = async (id: string) => {
    if (nas === "bad") { setState(id, { error: NAS_BLOCKED_TEXT }); return; }
    setState(id, { busy: true });
    try {
      await retry(id);
      setState(id, { done: "다시 시작했어요 · 대기 중" });
      window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
    } catch (error) { setState(id, { error: reasonOf(error) }); }
  };
  const closeProject = async (id: string, name: string) => {
    setState(id, { busy: true });
    try {
      await complete(id);
      setState(id, {});
      showUndo(`${name} — 실패 목록에서 닫았어요`, async () => {
        await mobileRequest(`/api/photo-storage/projects/${encodeURIComponent(id)}/restore`, { method: "POST" });
        await refreshProjects();
      });
    } catch (error) { setState(id, { error: reasonOf(error) }); }
  };
  const fill = (value: string) => { setText(value); setBlocked(false); setFocusKey((key) => key + 1); };
  const submit = (value: string) => {
    // 끊긴 줄 알면서 맡기면 나중에 실패로만 돌아온다. 보내기 전에 바로 말한다.
    if (nas === "bad") { setBlocked(true); return; }
    setText("");
    ask.send(value);
  };

  return <section className={ui.page} data-dock="tall" aria-label="사진 작업">
    <header className={ui.top}>
      <button type="button" className={ui.back} onClick={onBack} aria-label="뒤로"><ChevronLeft size={24} /></button>
      <h1>사진 작업</h1><MobileWorkerDots />
    </header>
    <MobileNasHelp />
    <MobileAskReply ask={ask} onOpenChat={onOpenChat} />

    <section className={ui.section}>
      <h2>진행 중<b>{running.length || ""}</b></h2>
      {!running.length && !canceled.length ? <p className={ui.hint}>지금 돌고 있는 작업이 없어요</p> : null}
      {running.map((job) => {
        const { current, total, stage } = job.progress ?? {};
        const counted = typeof current === "number" && Boolean(total);
        const left = counted ? minutesLeft(marks.current, job.id, current!, total!) : null;
        const label = job.status === "QUEUED" ? "대기 중" : STAGE_LABEL[stage?.toUpperCase() ?? ""] || "작업 중";
        return <ConfirmCard key={job.id} title={`${operationLabel(job)} · ${folderName(job)}`} error={states[job.id]?.error}
          detail={[label, counted ? `${current!.toLocaleString("ko-KR")} / ${total!.toLocaleString("ko-KR")}장` : "", left ? `약 ${left}분 남음` : ""].filter(Boolean).join(" · ")}
          actions={<button type="button" className={ui.button} style={{ flex: "0 0 auto" }} disabled={states[job.id]?.busy || Boolean(job.cancel_requested_at)} onClick={() => void cancel(job)}>{job.cancel_requested_at ? "취소 요청함 · 멈추는 중" : "취소"}</button>}>
          <span className={ui.bar} data-waiting={!counted || undefined} role="progressbar" aria-label={`${folderName(job)} 진행률`} aria-valuemin={0} aria-valuemax={total} aria-valuenow={counted ? current : undefined}><i style={counted ? { width: `${Math.min(100, Math.round(current! / total! * 100))}%` } : undefined} /></span>
        </ConfirmCard>;
      })}
      {canceled.map((job) => <ConfirmCard key={job.id} title={`${operationLabel(job)} · ${folderName(job)}`} detail="취소했어요 · NAS 원본은 그대로예요"
        actions={<button type="button" className={ui.button} style={{ flex: "0 0 auto" }} onClick={() => dismissJob(job.id)}>닫기</button>} />)}
    </section>

    {failedProjects.length || failedJobs.length ? <section className={ui.section}>
      <h2>실패<b>{failedCount || ""}</b></h2>
      {failedProjects.map((project) => {
        const state = states[project.id];
        const reason = project.merge_error || project.copy_error || project.classification_error;
        return <ConfirmCard key={project.id} title={project.project_name} tone={state?.done ? undefined : "fail"} detail={state?.done ?? photoFailureReason(reason)} error={state?.error}
          actions={state?.done ? undefined : <>
            <button type="button" className={ui.buttonMain} disabled={state?.busy} onClick={() => void retryProject(project.id)}>{state?.busy ? "처리 중…" : "다시 하기"}</button>
            <button type="button" className={ui.button} disabled={state?.busy} onClick={() => void closeProject(project.id, project.project_name)}>닫기</button>
          </>} />;
      })}
      {failedJobs.map((job) => <ConfirmCard key={job.id} tone="fail" title={`${operationLabel(job)} · ${folderName(job)}`} detail={photoFailureReason(job.error || job.message)} actions={<>
        <button type="button" className={ui.buttonMain} onClick={() => fill(`${folderName(job)} ${operationLabel(job)} 다시 해줘`)}>다시 하기</button>
        <button type="button" className={ui.button} onClick={() => dismissJob(job.id)}>닫기</button>
      </>} />)}
    </section> : null}

    {confirm.photoRows.length || confirm.confirmations.some(({ projectId }) => projectId) ? <section className={ui.section}>
      <h2>승인 대기</h2>
      <MobileConfirmList confirm={{ ...confirm, overdue: [], mailing: [], confirmations: confirm.confirmations.filter(({ projectId }) => projectId && !failedProjectIds.has(projectId)) }} onOpenMail={() => undefined} />
    </section> : null}

    {recent.length ? <section className={ui.section}>
      <h2>최근 끝남</h2>
      <div className={ui.rows}>{recent.map((entry) => {
        const next = NEXT_STEP[entry.title.split(" · ")[0]];
        return <div key={entry.id} className={ui.row}><span className={ui.rowText}>{entry.title}<small>{[relativeDay(entry.createdAt), next].filter(Boolean).join(" · ")}</small></span><span className={ui.badge}>완료</span></div>;
      })}</div>
    </section> : null}

    <MobileUndoStrip dock />
    <MobileInputDock>
      <div className={ui.chips}>{CHIPS.map(([label, start]) => <button type="button" key={label} className={ui.chip} onClick={() => fill(start)}>{label}</button>)}</div>
      {blocked ? <p className={ui.inputNote} role="alert">{NAS_BLOCKED_TEXT}</p> : null}
      <MobileInput value={text} onChange={(value) => { setText(value); setBlocked(false); }} focusKey={focusKey} onSubmit={submit} busy={ask.busy} label="사진 작업 시키기" placeholder="사진 작업 시키기" />
    </MobileInputDock>
  </section>;
}
