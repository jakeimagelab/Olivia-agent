import type { DirectUploadTargets } from "./uploadClient";
import type { LocalPersonSelectCandidate } from "./localImportRecords";
import type { PersonSelectUploadJob } from "./uploadQueue";
import { cancelPersonSelectUploadRuntime, type PersonSelectUploadRuntime } from "./uploadRuntime";

export type PersonSelectUploadDerivative = {
  sourceWidth: number;
  sourceHeight: number;
  thumb: Blob;
  preview: Blob;
};

export type PersonSelectUploadExecutionDependencies = {
  checkpoint(body: Record<string, unknown>): Promise<(Pick<PersonSelectUploadJob, "status"> & { targets?: DirectUploadTargets | null; alreadyUploaded?: boolean }) | void>;
  createDerivatives(file: File): Promise<PersonSelectUploadDerivative>;
  upload(eventId: string, form: FormData, signal: AbortSignal, targets?: DirectUploadTargets | null): Promise<void>;
  delay(milliseconds: number): Promise<void>;
  onDeferredCheckpoint?(phase: "failure", error: unknown): void;
};

export type PersonSelectUploadExecutionOptions = {
  concurrency?: number;
  maxRetries?: number;
};

export function personSelectTransferLimit() {
  if (typeof navigator === "undefined") return 4;
  const { deviceMemory, connection } = navigator as Navigator & {
    deviceMemory?: number; connection?: { saveData?: boolean; effectiveType?: string };
  };
  if ((deviceMemory ?? 8) <= 2 || connection?.saveData || /2g|3g/.test(connection?.effectiveType ?? "")) return 2;
  if ((navigator.hardwareConcurrency || 4) <= 4 || (deviceMemory ?? 8) <= 4) return 4;
  return 6;
}
const DEFAULT_MAX_RETRIES = 2;

function enqueuePath(runtime: PersonSelectUploadRuntime, relativePath: string) {
  if (runtime.queue.includes(relativePath) || runtime.canceled) return;
  if (runtime.paused) runtime.queue.unshift(relativePath);
  else runtime.queue.push(relativePath);
}

function createDerivativeForm(
  jobId: string,
  runtime: PersonSelectUploadRuntime,
  candidate: LocalPersonSelectCandidate,
  derivative: PersonSelectUploadDerivative,
) {
  const form = new FormData();
  form.set("layout", runtime.layout);
  form.set("relativePath", candidate.relativePath);
  form.set("sortOrder", String(runtime.sortOrderByPath.get(candidate.relativePath) ?? 0));
  form.set("sourceWidth", String(derivative.sourceWidth));
  form.set("sourceHeight", String(derivative.sourceHeight));
  form.set("uploadJobId", jobId);
  form.set("thumb", derivative.thumb, `${candidate.fileName}.thumb.jpg`);
  form.set("preview", derivative.preview, `${candidate.fileName}.preview.jpg`);
  return form;
}

export async function executePersonSelectUploadPath({
  jobId,
  runtime,
  relativePath,
  dependencies,
  maxRetries = DEFAULT_MAX_RETRIES,
}: {
  jobId: string;
  runtime: PersonSelectUploadRuntime;
  relativePath: string;
  dependencies: PersonSelectUploadExecutionDependencies;
  maxRetries?: number;
}) {
  const candidate = runtime.files.get(relativePath);
  if (!candidate) return;

  const attempt = (runtime.attempts.get(relativePath) ?? 0) + 1;
  runtime.attempts.set(relativePath, attempt);
  const controller = new AbortController();
  runtime.controllers.add(controller);

  const checkpoint = async (body: Record<string, unknown>) => {
    const job = await dependencies.checkpoint(body);
    if (job?.status === "canceled") cancelPersonSelectUploadRuntime(runtime);
    if (job?.status === "paused") runtime.paused = true;
    return job;
  };

  try {
    const result = await checkpoint({ action: "file_uploading", relativePath, attempts: attempt, direct: attempt === 1 });
    if (runtime.canceled || result?.alreadyUploaded) return;
    if (runtime.paused || controller.signal.aborted) { enqueuePath(runtime, relativePath); return; }
    const derivative = await dependencies.createDerivatives(candidate.file);
    if (runtime.paused || runtime.canceled || controller.signal.aborted) {
      if (!runtime.canceled) enqueuePath(runtime, relativePath);
      return;
    }
    const form = createDerivativeForm(jobId, runtime, candidate, derivative);
    if (attempt > 1) form.set("directFallback", "true");
    await dependencies.upload(runtime.eventId, form, controller.signal, result?.targets);
    return true;
  } catch (error) {
    if (controller.signal.aborted || runtime.paused || runtime.canceled) {
      if (!runtime.canceled) enqueuePath(runtime, relativePath);
      return;
    }
    if (attempt <= maxRetries) {
      await dependencies.delay(350 * attempt);
      enqueuePath(runtime, relativePath);
      return false;
    }
    try {
      await checkpoint({
        action: "file_failed",
        relativePath,
        attempts: attempt,
        error: error instanceof Error ? error.message : "업로드 실패",
      });
    } catch (checkpointError) {
      enqueuePath(runtime, relativePath);
      dependencies.onDeferredCheckpoint?.("failure", checkpointError);
      await dependencies.delay(1000);
    }
    return false;
  } finally {
    runtime.controllers.delete(controller);
  }
}

export async function pumpPersonSelectUploadRuntime({
  jobId,
  runtime,
  dependencies,
  options = {},
}: {
  jobId: string;
  runtime: PersonSelectUploadRuntime;
  dependencies: PersonSelectUploadExecutionDependencies;
  options?: PersonSelectUploadExecutionOptions;
}) {
  if (runtime.pumping || runtime.paused || runtime.canceled) return false;
  runtime.pumping = true;
  const limit = Math.max(1, options.concurrency ?? personSelectTransferLimit());
  let concurrency = options.concurrency === undefined ? Math.min(4, limit) : limit;
  let clean = 0;
  const active = new Set<Promise<void>>();
  try {
    while (active.size || (!runtime.paused && !runtime.canceled && runtime.queue.length)) {
      while (!runtime.paused && !runtime.canceled && active.size < concurrency && runtime.queue.length) {
        const relativePath = runtime.queue.shift()!;
        const task = executePersonSelectUploadPath({
          jobId, runtime, relativePath, dependencies, maxRetries: options.maxRetries,
        }).then((ok) => {
          if (options.concurrency !== undefined) return;
          if (ok === false) {
            concurrency = Math.max(1, Math.floor(concurrency / 2));
            clean = 0;
          } else if (ok && ++clean >= 12) {
            concurrency = Math.min(limit, concurrency + 1);
            clean = 0;
          }
        }).finally(() => { active.delete(task); });
        active.add(task);
      }
      if (active.size) await Promise.race(active);
    }
    return true;
  } finally {
    runtime.pumping = false;
  }
}
