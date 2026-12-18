import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { PATCH } from "@/app/api/person-select/[eventId]/upload-jobs/[jobId]/route";
import { POST } from "@/app/api/person-select/[eventId]/upload-jobs/route";
import { getSupabaseAdmin } from "@/lib/supabase";
import { checkpointPersonSelectUpload, tryPersonSelectUploadRpc } from "@/lib/person-select/uploadJobsServer";

vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: vi.fn() }));
vi.mock("@/lib/passkey", () => ({ isAdminSession: () => true }));

afterEach(() => { vi.restoreAllMocks(); });

const checkpoint = "checkpoint_person_select_upload";
const register = "register_person_select_upload_batch";
const context = { params: Promise.resolve({ eventId: "event", jobId: "job" }) };
const relativePath = "촬영/홍길동/스크럽/001.jpg";
const job = { id: "job", event_id: "event", status: "queued", total_count: 5000, updated_at: "2026-12-17T01:00:00Z" };
const missing = () => Response.json({ code: "PGRST202", message: "Not installed" }, { status: 404 });

function mockDatabase(fetch: typeof globalThis.fetch) {
  const client = createClient("https://mock.invalid", "test-only", { global: { fetch } });
  vi.mocked(getSupabaseAdmin).mockReturnValue(client as ReturnType<typeof getSupabaseAdmin>);
  return getSupabaseAdmin();
}

function startUpload() {
  return PATCH(new NextRequest("http://localhost/upload", {
    method: "PATCH", body: JSON.stringify({ action: "file_uploading", relativePath, direct: true, fileId: "untrusted" }),
  }), context);
}

it("counts a large job in one snapshot, refreshes after a CAS conflict and signs only the registered file", async () => {
  const versions = [job.updated_at, "2026-12-17T01:00:01Z"];
  const signed: string[] = [];
  let snapshots = 0;
  let updates = 0;
  let fileWrites = 0;
  mockDatabase(async (url, init) => {
    const { pathname, searchParams: query } = new URL(String(url));
    if (pathname.endsWith("/rpc/" + checkpoint)) return missing();
    if (pathname.endsWith("/person_select_upload_job_files")) {
      expect(init?.method).toBe("PATCH");
      expect(query.get("relative_path")).toBe("eq." + relativePath);
      expect(query.get("event_id")).toBe("eq.event");
      expect(query.get("job_id")).toBe("eq.job");
      expect(query.get("select")).toBe("id,status");
      expect(JSON.parse(String(init?.body))).toMatchObject({ status: "uploading", completed_at: null });
      fileWrites++;
      return Response.json([{ id: "registered", status: "uploading" }]);
    }
    if (pathname.includes("/object/upload/sign/")) {
      signed.push(pathname.split("/").slice(-2).join("/"));
      return Response.json({ url: pathname.slice("/storage/v1".length) + "?token=temp" });
    }
    expect(pathname).toMatch(/\/person_select_upload_jobs$/);
    if (init?.method === "PATCH") {
      expect(query.get("updated_at")).toBe("eq." + versions[updates]);
      expect(query.get("status")).toBe("eq.queued");
      const patch = JSON.parse(String(init.body));
      return Response.json(updates++ ? [{ ...job, ...patch }] : []);
    }
    if (query.get("select") === "*") {
      expect(query.get("event_id")).toBe("eq.event");
      return Response.json([job]);
    }
    for (const [alias, status] of [["done", "completed"], ["failed", "failed"], ["active", "uploading"]]) {
      expect(query.get("select")).toContain(alias + ":person_select_upload_job_files(count)");
      expect(query.get(alias + ".status")).toBe("eq." + status);
    }
    return Response.json([{ ...job, updated_at: versions[snapshots], done: [{ count: 1750 + snapshots++ }],
      failed: [{ count: 2 }], active: [{ count: 1 }] }]);
  });

  expect(await (await startUpload()).json()).toMatchObject({
    ok: true, alreadyUploaded: false, targets: { thumb: expect.stringContaining("token=temp") },
    job: { status: "uploading", success_count: 1751, pending_count: 3246, failed_count: 2, active_count: 1 },
  });
  expect({ snapshots, updates, fileWrites }).toEqual({ snapshots: 2, updates: 2, fileWrites: 1 });
  expect(signed.sort()).toEqual(["event/registered_preview.jpg", "event/registered_thumb.jpg"]);
});

it.each(["completed", "missing", "paused", "canceled"])("never signs a %s file or job", async (state) => {
  const files: string[] = [];
  const signed: string[] = [];
  mockDatabase(async (url, init) => {
    const { pathname, searchParams: query } = new URL(String(url));
    if (pathname.endsWith("/rpc/" + checkpoint)) return missing();
    if (pathname.includes("/object/upload/sign/")) signed.push(pathname);
    if (pathname.endsWith("/person_select_upload_job_files")) {
      files.push(init?.method ?? "");
      expect(query.get("relative_path")).toBe("eq." + relativePath);
      expect(query.get("event_id")).toBe("eq.event");
      expect(query.get("job_id")).toBe("eq.job");
      return Response.json(init?.method === "PATCH" || state === "missing" ? [] : [{ id: "known", status: "completed" }]);
    }
    if (query.get("select")?.includes("done:")) {
      return Response.json([{ ...job, done: [{ count: 1 }], failed: [{ count: 0 }], active: [{ count: 2 }] }]);
    }
    return Response.json([{ ...job, status: state === "paused" || state === "canceled" ? state : "uploading" }]);
  });
  const response = await startUpload();
  expect(response.status).toBe(state === "missing" ? 500 : 200);
  if (state !== "missing") expect(await response.json()).toMatchObject({ targets: null, alreadyUploaded: state === "completed" });
  expect(files).toEqual(state === "completed" || state === "missing" ? ["PATCH", "GET"] : []);
  expect(signed).toEqual([]);
});

it("falls back to paged counts when the database does not support embedded counts", async () => {
  const offsets: number[] = [];
  mockDatabase(async (url, init) => {
    const { pathname, searchParams: query } = new URL(String(url));
    if (pathname.endsWith("/rpc/" + checkpoint)) return missing();
    if (pathname.endsWith("/person_select_upload_job_files")) {
      if (init?.method === "PATCH") return Response.json([{ id: "file", status: "completed" }]);
      offsets.push(Number(query.get("offset")));
      return Response.json(Array(offsets.length === 1 ? 1000 : 2).fill({ status: "completed" }));
    }
    if (query.get("select")?.includes("done:")) return Response.json({ code: "PGRST200", message: "No relationship" }, { status: 400 });
    return Response.json([init?.method === "PATCH" ? JSON.parse(String(init.body)) : job]);
  });
  await expect(checkpointPersonSelectUpload({ eventId: "event", jobId: "job", relativePath, status: "completed", imageId: "image" }))
    .resolves.toMatchObject({ job: { success_count: 1002, pending_count: 3998 }, fileStatus: "completed" });
  expect(offsets).toEqual([0, 1000]);
});

it("caches only missing RPCs per client and per function, then retries after 30 seconds", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
  const requests: string[] = [];
  const fetch = async (url: RequestInfo | URL) => {
    requests.push(new URL(String(url)).pathname.split("/").at(-1)!);
    return requests.length < 4 ? missing() : Response.json({ job });
  };
  const db = mockDatabase(fetch);
  await tryPersonSelectUploadRpc(db, checkpoint, {});
  await tryPersonSelectUploadRpc(db, checkpoint, {});
  await tryPersonSelectUploadRpc(db, register, {});
  await tryPersonSelectUploadRpc(mockDatabase(fetch), checkpoint, {});
  now.mockReturnValue(31_001);
  await expect(tryPersonSelectUploadRpc(db, checkpoint, {})).resolves.toMatchObject({ data: { job } });
  expect(requests).toEqual([checkpoint, register, checkpoint, checkpoint]);
});

it("never replays a failed RPC as a legacy write, and retries the RPC on a later request", async () => {
  const requests: string[] = [];
  mockDatabase(async (url) => {
    requests.push(new URL(String(url)).pathname);
    return Response.json({ code: "42501", message: "denied" }, { status: 403 });
  });
  for (let i = 0; i < 2; i++) {
    expect((await startUpload()).status).toBe(500);
    const response = await POST(new NextRequest("http://localhost/register", { method: "POST", body: JSON.stringify({
      layout: "project", files: [{ relativePath, fileName: "001.jpg", size: 42, lastModified: 0 }],
    }) }), context);
    expect(response.status).toBe(500);
  }
  expect(requests).toEqual([checkpoint, register, checkpoint, register].map((name) => "/rest/v1/rpc/" + name));
});
