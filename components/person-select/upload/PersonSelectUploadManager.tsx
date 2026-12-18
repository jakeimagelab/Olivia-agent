"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { LocalPersonSelectScan, PersonSelectImportLayout } from "@/lib/person-select/localImport";
import { createDerivativePool } from "@/lib/person-select/derivativePool";
import type { PersonSelectUploadJob } from "@/lib/person-select/uploadQueue";
import { pumpPersonSelectUploadRuntime, type PersonSelectUploadExecutionDependencies } from "@/lib/person-select/uploadExecution";
import {
  cancelPersonSelectUploadRuntime,
  createPersonSelectUploadRuntime,
  personSelectUploadManifest,
  resumablePersonSelectUploadPaths,
  type PersonSelectUploadRuntime,
} from "@/lib/person-select/uploadRuntime";
import {
  createPersonSelectUploadJob,
  loadPersonSelectUploadJob,
  loadPersonSelectUploadJobs,
  requestPersonSelectCheckpoint,
  updatePersonSelectUploadJob,
  uploadPersonSelectDerivative,
} from "@/lib/person-select/uploadClient";

type StartUploadInput = {
  eventId: string;
  projectTitle: string;
  layout: PersonSelectImportLayout;
  sourceName: string;
  scan: LocalPersonSelectScan;
};

type UploadManagerValue = {
  jobs: PersonSelectUploadJob[];
  startLocalUpload(input: StartUploadInput): Promise<string>;
  reattachLocalFiles(jobId: string, scan: LocalPersonSelectScan): Promise<void>;
  pause(jobId: string): Promise<void>;
  resume(jobId: string): Promise<void>;
  retryFailed(jobId: string): Promise<void>;
  cancel(jobId: string): Promise<void>;
  refresh(): Promise<void>;
};

function isOlderProgress(previous: PersonSelectUploadJob, job: PersonSelectUploadJob) {
  if (previous.status === "canceled" || job.status === "canceled") return job.status !== "canceled";
  return Boolean(previous.updated_at && job.updated_at && Date.parse(previous.updated_at) > Date.parse(job.updated_at));
}

const UploadManagerContext = createContext<UploadManagerValue | null>(null);
export function PersonSelectUploadProvider({ children }: { children: ReactNode }) {
  const [jobs, setJobs] = useState<PersonSelectUploadJob[]>([]);
  const mountedRef = useRef(true);
  const runtimesRef = useRef(new Map<string, PersonSelectUploadRuntime>());

  const stopCanceledRuntime = useCallback((job: PersonSelectUploadJob) => {
    if (job.status !== "canceled") return;
    const runtime = runtimesRef.current.get(job.id);
    if (!runtime) return;
    cancelPersonSelectUploadRuntime(runtime);
    runtimesRef.current.delete(job.id);
  }, []);

  const mergeJob = useCallback((job: PersonSelectUploadJob) => {
    if (!mountedRef.current) return;
    stopCanceledRuntime(job);
    const next = runtimesRef.current.has(job.id) ? { ...job, needs_file_reselection: false } : job;
    setJobs((current) => {
      const previous = current.find((item) => item.id === job.id);
      if (previous && isOlderProgress(previous, job)) return current;
      return [next, ...current.filter((item) => item.id !== job.id)]
        .sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
    });
  }, [stopCanceledRuntime]);

  const refresh = useCallback(async () => {
    const jobs = await loadPersonSelectUploadJobs();
    if (!jobs || !mountedRef.current) return;
    jobs.forEach(stopCanceledRuntime);
    const runtimeIds = new Set(runtimesRef.current.keys());
    setJobs((current) => jobs.map((job) => {
      const previous = current.find((item) => item.id === job.id);
      if (previous && isOlderProgress(previous, job)) return previous;
      const active = ["queued", "uploading", "paused"].includes(job.status);
      if (active && !runtimeIds.has(job.id)) return { ...job, needs_file_reselection: true, active_count: 0 };
      if (active && runtimeIds.has(job.id)) return { ...job, needs_file_reselection: false };
      return job;
    }));
  }, [stopCanceledRuntime]);

  const patchJob = useCallback(async (job: PersonSelectUploadJob | { id: string; event_id: string }, body: Record<string, unknown>) => {
    const result = await updatePersonSelectUploadJob(job, body);
    mergeJob(result);
    return result;
  }, [mergeJob]);

  const readJobFiles = useCallback(async (eventId: string, jobId: string) => {
    const result = await loadPersonSelectUploadJob(eventId, jobId);
    mergeJob(result.job);
    return result;
  }, [mergeJob]);

  const pump = useCallback(async (jobId: string) => {
    const runtime = runtimesRef.current.get(jobId);
    if (!runtime) return;
    if (runtime.pumping || runtime.paused || runtime.canceled || !runtime.queue.length) return;
    const pool = createDerivativePool();
    let lastUpdate = 0;
    let directFailures = 0;
    let lastJob: PersonSelectUploadJob | undefined;
    const progress = (job: PersonSelectUploadJob) => {
      if (lastJob && isOlderProgress(lastJob, job)) return;
      if (runtimesRef.current.get(jobId) !== runtime && job.status !== "canceled") return;
      lastJob = job;
      if (Date.now() - lastUpdate >= 500 || !["queued", "uploading"].includes(job.status)) {
        lastUpdate = Date.now();
        mergeJob(job);
      }
    };
    const dependencies: PersonSelectUploadExecutionDependencies = {
      checkpoint: async (body) => {
        const checkpoint = directFailures >= 2 ? { ...body, direct: false } : body;
        const { job, targets, alreadyUploaded } = await requestPersonSelectCheckpoint({ id: jobId, event_id: runtime.eventId }, checkpoint);
        if (checkpoint.direct && !targets && !alreadyUploaded) directFailures++;
        progress(job);
        return { status: job.status, targets, alreadyUploaded };
      },
      createDerivatives: pool.convert,
      upload: async (...args) => {
        const job = await uploadPersonSelectDerivative(...args);
        if (args[3]) directFailures = args[1].has("directFallback") ? directFailures + 1 : 0;
        if (job) progress(job);
      },
      delay: (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds)),
      onDeferredCheckpoint: (_phase, error) => {
        if (process.env.NODE_ENV !== "production") console.debug("[person-select-upload] failure checkpoint retry", error);
      },
    };
    try {
      await pumpPersonSelectUploadRuntime({ jobId, runtime, dependencies });
    } finally {
      pool.close();
    }
    if (runtimesRef.current.get(jobId) !== runtime) return;
    if (lastJob) mergeJob(lastJob);
    if (lastJob?.status === "completed" || lastJob?.status === "canceled") {
      runtimesRef.current.delete(jobId);
    } else if (!runtime.paused && !runtime.canceled && !runtime.registering) {
      // Let the user select the remainder if only some of the original paths matched.
      if (runtime.partialSelection) runtimesRef.current.delete(jobId);
      // A compatible older server may not return the job from the last POST.
      await refresh().catch(() => undefined);
    }
  }, [mergeJob, refresh]);

  const startLocalUpload = useCallback(async (input: StartUploadInput) => {
    if (!input.scan.files.length) throw new Error("올릴 사진이 없습니다.");
    const runtime = createPersonSelectUploadRuntime({
      eventId: input.eventId, layout: input.layout, files: input.scan.files, queue: [],
    });
    runtime.registering = true;
    let currentId: string | undefined;
    try {
      const result = await createPersonSelectUploadJob({
        eventId: input.eventId, layout: input.layout, sourceName: input.sourceName,
        files: personSelectUploadManifest(input.scan), prepare: { additionalFolders: input.scan.additionalFolders },
        onRegistered(job, paths) {
          if (runtime.canceled) throw new Error("업로드가 취소되었습니다.");
          currentId = job.id;
          runtimesRef.current.set(job.id, runtime);
          runtime.queue.push(...paths);
          mergeJob(job);
          if (job.status === "completed") runtimesRef.current.delete(job.id);
          else if (paths.length) void pump(job.id);
        },
      });
      return String(result.job.id);
    } catch (error) {
      if (currentId && !runtime.canceled) {
        runtime.paused = true;
        runtime.controllers.forEach((controller) => controller.abort());
        runtimesRef.current.delete(currentId);
        await refresh().catch(() => undefined);
      }
      throw error;
    } finally {
      runtime.registering = false;
    }
  }, [mergeJob, pump, refresh]);

  const reattachLocalFiles = useCallback(async (jobId: string, scan: LocalPersonSelectScan) => {
    const job = jobs.find((item) => item.id === jobId);
    if (!job) throw new Error("업로드 작업을 찾을 수 없습니다.");
    let details = await readJobFiles(job.event_id, jobId);
    // A reload may interrupt registration after earlier batches have already uploaded.
    if (details.files.length < details.job.total_count) {
      const registered = new Set(details.files.map((file) => file.relative_path));
      const manifest = personSelectUploadManifest(scan);
      const selected = new Map(manifest.map((file) => [file.relativePath, file]));
      const missing = manifest.filter((file) => !registered.has(file.relativePath));
      if (details.files.some((file) => {
        const candidate = selected.get(file.relative_path);
        return !candidate || candidate.size !== Number(file.file_size) || candidate.lastModified !== Number(file.last_modified);
      })) throw new Error("처음 선택한 원본 폴더를 다시 선택해 주세요.");
      if (scan.files.length !== details.job.total_count || registered.size + missing.length !== scan.files.length) {
        throw new Error("처음 선택한 원본 폴더를 다시 선택해 주세요.");
      }
      await createPersonSelectUploadJob({
        eventId: job.event_id, layout: job.layout, sourceName: job.source_name, files: missing,
        resume: { jobId, totalCount: details.job.total_count }, prepare: { additionalFolders: scan.additionalFolders },
      });
      details = await readJobFiles(job.event_id, jobId);
      if (details.job.status === "completed") return;
    }
    const runtime = createPersonSelectUploadRuntime({ eventId: job.event_id, layout: job.layout, files: scan.files, queue: [] });
    const queue = resumablePersonSelectUploadPaths(details.files, runtime.files);
    if (!queue.length) throw new Error("남은 파일과 일치하는 사진을 찾지 못했습니다. 같은 원본 폴더를 다시 선택해 주세요.");
    runtime.partialSelection = details.files.filter((file) => ["pending", "failed", "uploading"].includes(file.status)).length > queue.length;
    runtime.queue = queue;
    runtimesRef.current.set(jobId, runtime);
    await patchJob(job, { action: "retry_failed" });
    void pump(jobId);
  }, [jobs, patchJob, pump, readJobFiles]);

  const pause = useCallback(async (jobId: string) => {
    const job = jobs.find((item) => item.id === jobId); if (!job) return;
    const runtime = runtimesRef.current.get(jobId); if (runtime) { runtime.paused = true; runtime.controllers.forEach((controller) => controller.abort()); }
    await patchJob(job, { action: "pause" });
  }, [jobs, patchJob]);

  const resume = useCallback(async (jobId: string) => {
    const job = jobs.find((item) => item.id === jobId); if (!job) return;
    const runtime = runtimesRef.current.get(jobId);
    if (!runtime) throw new Error("브라우저가 원본 파일 권한을 잃었습니다. 같은 폴더를 다시 선택해 이어서 올려주세요.");
    await patchJob(job, { action: "resume" });
    runtime.paused = false;
    void pump(jobId);
  }, [jobs, patchJob, pump]);

  const retryFailed = useCallback(async (jobId: string) => {
    const job = jobs.find((item) => item.id === jobId); if (!job) return;
    const runtime = runtimesRef.current.get(jobId);
    if (!runtime) throw new Error("같은 폴더를 다시 선택한 뒤 실패 파일을 이어서 올려주세요.");
    const details = await readJobFiles(job.event_id, jobId);
    const failed = details.files.filter((file) => file.status === "failed" && runtime.files.has(file.relative_path));
    for (const file of failed) {
      runtime.attempts.delete(file.relative_path);
      runtime.queue.push(file.relative_path);
    }
    runtime.paused = false;
    await patchJob(job, { action: "retry_failed" });
    void pump(jobId);
  }, [jobs, patchJob, pump, readJobFiles]);

  const cancel = useCallback(async (jobId: string) => {
    const job = jobs.find((item) => item.id === jobId); if (!job) return;
    const runtime = runtimesRef.current.get(jobId);
    if (runtime) cancelPersonSelectUploadRuntime(runtime);
    await patchJob(job, { action: "cancel" });
    runtimesRef.current.delete(jobId);
  }, [jobs, patchJob]);

  useEffect(() => {
    mountedRef.current = true;
    let refreshInFlight = false;
    const refreshVisible = async () => {
      if (document.visibilityState !== "visible" || refreshInFlight) return;
      refreshInFlight = true;
      try { await refresh(); } finally { refreshInFlight = false; }
    };
    const resume = () => { if (document.visibilityState === "visible") void refreshVisible(); };
    void refreshVisible();
    const timer = window.setInterval(() => void refreshVisible(), 8_000);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("focus", resume);
    return () => {
      mountedRef.current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("focus", resume);
    };
  }, [refresh]);

  const value = useMemo<UploadManagerValue>(() => ({ jobs, startLocalUpload, reattachLocalFiles, pause, resume, retryFailed, cancel, refresh }), [cancel, jobs, pause, reattachLocalFiles, refresh, resume, retryFailed, startLocalUpload]);
  return <UploadManagerContext.Provider value={value}>{children}</UploadManagerContext.Provider>;
}

export function usePersonSelectUploadManager() {
  const value = useContext(UploadManagerContext);
  if (!value) throw new Error("PersonSelectUploadProvider가 필요합니다.");
  return value;
}
