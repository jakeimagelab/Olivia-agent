import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createPersonSelectUploadJob,
  preparePersonSelectLocalImport,
  loadPersonSelectUploadJobs,
  updatePersonSelectUploadJob,
} from "@/lib/person-select/uploadClient";

afterEach(() => vi.unstubAllGlobals());

describe("person select upload client", () => {
  it("treats a failed polling response as unavailable without throwing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 503 })));

    await expect(loadPersonSelectUploadJobs()).resolves.toBeNull();
  });

  it("returns the persisted job from a checkpoint update", async () => {
    const job = { id: "job-1", event_id: "event-1", status: "paused" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ok: true, job })));

    await expect(updatePersonSelectUploadJob(job as never, { action: "pause" })).resolves.toEqual(job);
  });

  it("keeps completed paths when creating a resumable job", async () => {
    const job = { id: "job-1", event_id: "event-1", status: "queued" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ok: true, job, completedPaths: ["A.JPG"] })));

    const result = await createPersonSelectUploadJob({ eventId: "event-1", layout: "project", sourceName: "촬영", files: [] });
    expect(result).toEqual({ job, completedPaths: ["A.JPG"] });
  });
});

it("sends every photo from a 5,001-file tree as one resumable job and keeps folder-only branches", async () => {
  const files = Array.from({ length: 5001 }, (_, i) => ({
    relativePath: `팀${i}/단체사진/001.jpg`, fileName: "001.jpg", size: 15, lastModified: 19, idempotencyKey: String(i),
  }));
  const job = { id: "job-1", total_count: files.length, status: "queued" };
  const prepared: string[] = [];
  const queued: string[] = [];
  const extra: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const paths = body.files.map((file: { relativePath: string }) => file.relativePath);
    if (url.endsWith("/local-import")) {
      prepared.push(...paths);
      extra.push(...body.additionalFolders);
      return Response.json({ ok: true });
    }
    expect(body.totalCount).toBe(files.length);
    expect(body.jobId).toBe(queued.length ? job.id : undefined);
    expect(paths.length).toBeLessThanOrEqual(1000);
    queued.push(...paths);
    return Response.json({ ok: true, job, completedPaths: [paths[0]] });
  }));
  await preparePersonSelectLocalImport("event", "project", files, ["빈 폴더/추가촬영"]);
  const result = await createPersonSelectUploadJob({ eventId: "event", layout: "project", sourceName: "촬영", files });
  expect(prepared).toEqual(files.map((file) => file.relativePath));
  expect(queued).toEqual(prepared);
  expect(extra).toEqual(["빈 폴더/추가촬영"]);
  expect(result.completedPaths).toEqual(queued.filter((_, index) => index % 1000 === 0));
});
