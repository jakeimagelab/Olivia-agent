import type { PersonSelectImportLayout } from "./localImportRecords";
import type { PersonSelectUploadJob, UploadManifestFile } from "./uploadQueue";
import type { PersonSelectUploadJobFile } from "./uploadRuntime";

export type DirectUploadTargets = { thumb: string; preview: string };

type UploadJsonBody = {
  targets?: DirectUploadTargets | null;
  alreadyUploaded?: boolean;
  streaming?: boolean;
  ok?: boolean;
  error?: string;
  job?: PersonSelectUploadJob;
  jobs?: PersonSelectUploadJob[];
  files?: PersonSelectUploadJobFile[];
  completedPaths?: unknown[];
};

async function readUploadJson(response: Response) {
  return response.json().catch(() => ({})) as Promise<UploadJsonBody>;
}

export async function loadPersonSelectUploadJobs(limit = 20) {
  const response = await fetch(`/api/person-select/upload-jobs?limit=${limit}`, { cache: "no-store" });
  const body = await readUploadJson(response);
  if (!response.ok || !body.ok) return null;
  return body.jobs ?? [];
}

export async function requestPersonSelectCheckpoint(
  job: Pick<PersonSelectUploadJob, "id" | "event_id">,
  update: Record<string, unknown>,
) {
  const response = await fetch(`/api/person-select/${job.event_id}/upload-jobs/${job.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  });
  const body = await readUploadJson(response);
  if (!response.ok || !body.ok || !body.job) throw new Error(body.error || "업로드 상태를 저장하지 못했습니다.");
  return { job: body.job, targets: body.targets, alreadyUploaded: body.alreadyUploaded };
}

export async function updatePersonSelectUploadJob(
  job: Pick<PersonSelectUploadJob, "id" | "event_id">,
  update: Record<string, unknown>,
) {
  return (await requestPersonSelectCheckpoint(job, update)).job;
}

export async function loadPersonSelectUploadJob(eventId: string, jobId: string) {
  const response = await fetch(`/api/person-select/${eventId}/upload-jobs/${jobId}`, { cache: "no-store" });
  const body = await readUploadJson(response);
  if (!response.ok || !body.ok || !body.job) throw new Error(body.error || "업로드 작업을 불러오지 못했습니다.");
  return { job: body.job, files: body.files ?? [] };
}

// Keep each request small without limiting the number of folders or photos selected.
const MANIFEST_BATCH_SIZE = 1_000;

export async function preparePersonSelectLocalImport(
  eventId: string,
  layout: PersonSelectImportLayout,
  files: readonly Pick<UploadManifestFile, "relativePath" | "fileName">[],
  additionalFolders?: readonly string[],
) {
  const length = Math.max(files.length, additionalFolders?.length ?? 0);
  for (let offset = 0; offset < length; offset += MANIFEST_BATCH_SIZE) {
    const end = offset + MANIFEST_BATCH_SIZE;
    const response = await fetch(`/api/person-select/${eventId}/local-import`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ layout, skipExistingPaths: true, files: files.slice(offset, end), additionalFolders: additionalFolders?.slice(offset, end) }),
    });
    const body = await readUploadJson(response);
    if (!response.ok || !body.ok) throw new Error(body.error || "사진 업로드를 준비하지 못했습니다.");
  }
}

export async function createPersonSelectUploadJob({
  eventId, layout, sourceName, files, resume, prepare, onRegistered,
}: {
  eventId: string;
  layout: PersonSelectImportLayout;
  sourceName: string;
  files: readonly UploadManifestFile[];
  resume?: { jobId: string; totalCount: number };
  prepare?: { additionalFolders?: readonly string[] };
  onRegistered?(job: PersonSelectUploadJob, paths: string[]): void;
}) {
  let job: PersonSelectUploadJob | undefined;
  const completedPaths: string[] = [];
  let ready: string[] = [];
  for (let offset = 0; offset < Math.max(1, files.length); offset += MANIFEST_BATCH_SIZE) {
    const batch = files.slice(offset, offset + MANIFEST_BATCH_SIZE);
    if (prepare) {
      await preparePersonSelectLocalImport(eventId, layout, batch.map(({ relativePath, fileName }) => ({ relativePath, fileName })),
        offset === 0 ? prepare.additionalFolders : undefined);
    }
    const response = await fetch(`/api/person-select/${eventId}/upload-jobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        layout, sourceName, files: batch, jobId: job?.id ?? resume?.jobId,
        totalCount: resume?.totalCount ?? files.length,
      }),
    });
    const body = await readUploadJson(response);
    if (!response.ok || !body.ok || !body.job) throw new Error(body.error || "업로드 작업을 만들지 못했습니다.");
    job = body.job;
    const completed = new Set(Array.isArray(body.completedPaths) ? body.completedPaths.map(String) : []);
    completedPaths.push(...completed);
    if (onRegistered) {
      for (const file of batch) if (!completed.has(file.relativePath)) ready.push(file.relativePath);
      if (body.streaming || offset + batch.length === files.length) {
        onRegistered(job, ready);
        ready = [];
      }
    }
  }
  if (!job) throw new Error("사진 업로드 목록을 확인해 주세요.");
  return { job, completedPaths };
}

async function putSignedJpeg(url: string, file: FormDataEntryValue | null, signal: AbortSignal) {
  if (!(file instanceof Blob)) throw new Error("전송할 사진이 없습니다.");
  const response = await fetch(url, {
    method: "PUT", body: file, signal, credentials: "omit", redirect: "error",
    headers: { "Content-Type": "image/jpeg", "x-upsert": "false", "Cache-Control": "max-age=3600" },
  });
  if (!response.ok) throw new Error("스토리지 전송에 실패했습니다.");
}

export async function uploadPersonSelectDerivative(
  eventId: string,
  form: FormData,
  signal: AbortSignal,
  targets?: DirectUploadTargets | null,
) {
  const send = (body: FormData) => fetch(`/api/person-select/${eventId}/local-import`, { method: "POST", body, signal });
  let response: Response | undefined;
  if (targets) {
    const writes = await Promise.allSettled([
      putSignedJpeg(targets.thumb, form.get("thumb"), signal),
      putSignedJpeg(targets.preview, form.get("preview"), signal),
    ]);
    signal.throwIfAborted();
    if (writes.every((result) => result.status === "fulfilled")) {
      const metadata = new FormData();
      form.forEach((value, key) => { if (typeof value === "string") metadata.set(key, value); });
      metadata.set("direct", "true");
      response = await send(metadata);
    }
    if (!response || response.status === 422) {
      form.set("directFallback", "true");
      response = undefined;
    }
  }
  response ??= await send(form);
  const body = await readUploadJson(response);
  if (!response.ok || !body.ok) throw new Error(body.error || "업로드 실패");
  return body.job;
}
