import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getSupabaseAdmin } from "@/lib/supabase";
import { collectLocalPersonSelectFolder } from "@/lib/person-select/localFolderImport";
import { createPersonSelectUploadJob, uploadPersonSelectDerivative } from "@/lib/person-select/uploadClient";
import { personSelectTransferLimit, pumpPersonSelectUploadRuntime } from "@/lib/person-select/uploadExecution";
import { createPersonSelectUploadRuntime } from "@/lib/person-select/uploadRuntime";
import { validateDirectOriginalUpload } from "@/lib/person-select/server/directOriginalUpload";
import { renderOriginalDerivatives } from "@/scripts/person-select-import";
import { POST } from "@/app/api/person-select/[eventId]/local-import/route";
import { PATCH } from "@/app/api/person-select/[eventId]/upload-jobs/[jobId]/route";

vi.mock("@/lib/passkey", () => ({ isAdminSession: () => true }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const jpeg = (width: number) => sharp({ create: { width, height: 10, channels: 3, background: "white" } }).jpeg().toBuffer();

it("keeps file reads bounded and preserves every nested path", async () => {
  let active = 0;
  let peak = 0;
  const root = {
    name: "원본", async *entries() {
      for (let i = 0; i < 60; i++) {
        yield [i + ".jpg", {
          kind: "file", async getFile() {
            peak = Math.max(peak, ++active);
            await new Promise((resolve) => setTimeout(resolve, 1));
            active--;
            return new File(["jpeg"], i + ".jpg");
          },
        }];
      }
    },
  };
  const { scan } = await collectLocalPersonSelectFolder(root as unknown as FileSystemDirectoryHandle, "project");
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(12);
  expect(scan.files).toHaveLength(60);
  expect(new Set(scan.files.map((file) => file.relativePath)).size).toBe(60);
});

it("dispatches batch one before preparing batch two and skips already uploaded paths", async () => {
  const files = Array.from({ length: 2001 }, (_, i) => ({
    relativePath: `팀${i}/001.jpg`, fileName: "001.jpg", size: 42, lastModified: 19, idempotencyKey: String(i),
  }));
  const actions: string[] = [];
  const queued: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (init.method === "PUT") {
      expect(body.skipExistingPaths).toBe(true);
      actions.push("prepare");
      return Response.json({ ok: true });
    }
    actions.push("register");
    return Response.json({ ok: true, streaming: true, job: { id: "job" }, completedPaths: [body.files[0].relativePath] });
  }));
  await createPersonSelectUploadJob({
    eventId: "event", layout: "project", sourceName: "촬영", files, prepare: { additionalFolders: ["비움"] },
    onRegistered: (_job, paths) => { actions.push("dispatch"); queued.push(...paths); },
  });
  expect(actions).toEqual(Array(3).fill(["prepare", "register", "dispatch"]).flat());
  expect(queued).toEqual(files.filter((_, i) => i % 1000 !== 0).map((file) => file.relativePath));
});

it("ramps up on a healthy desktop and limits constrained devices", async () => {
  vi.stubGlobal("navigator", { hardwareConcurrency: 12, deviceMemory: 8 });
  const files = Array.from({ length: 50 }, (_, i) => ({
    file: new File(["image"], i + ".jpg"), relativePath: i + ".jpg", fileName: i + ".jpg",
    category: "photo", ownerName: null, ownerGroup: null,
  }));
  const runtime = createPersonSelectUploadRuntime({ eventId: "e", layout: "project", files, queue: files.map((f) => f.relativePath) });
  let active = 0;
  let peak = 0;
  const sent: string[] = [];
  await pumpPersonSelectUploadRuntime({ jobId: "job", runtime, dependencies: {
    checkpoint: async () => ({ status: "uploading" }),
    createDerivatives: async () => ({ sourceWidth: 4, sourceHeight: 4, thumb: new Blob(), preview: new Blob() }),
    upload: async (_, form) => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      sent.push(String(form.get("relativePath")));
      active--;
    },
    delay: async () => undefined,
  } });
  expect(peak).toBe(6);
  expect(new Set(sent).size).toBe(files.length);
  vi.stubGlobal("navigator", { hardwareConcurrency: 8, connection: { saveData: true } });
  expect(personSelectTransferLimit()).toBe(2);
});

describe("direct and compatible uploads", () => {
  const targets = { thumb: "https://mock.invalid/thumb", preview: "https://mock.invalid/preview" };
  it.each(["ok", "blocked", "invalid"] as const)("handles %s storage without forwarding the original", async (scenario) => {
    const form = new FormData();
    const blob = new Blob(["image"], { type: "image/jpeg" });
    form.set("thumb", blob);
    form.set("preview", blob);
    form.set("relativePath", "촬영/001.jpg");
    const requests: FormData[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === "PUT") {
        expect(init.credentials).toBe("omit");
        expect(init.body).toBeInstanceOf(Blob);
        if (scenario === "blocked" && url === targets.preview) throw new TypeError("blocked");
        return Response.json({});
      }
      const body = init.body as FormData;
      requests.push(body);
      if (body.has("direct")) {
        expect(body.has("thumb") || body.has("preview")).toBe(false);
        if (scenario === "invalid") return Response.json({ ok: false }, { status: 422 });
      }
      return Response.json({ ok: true, job: { status: "completed" } });
    }));
    await expect(uploadPersonSelectDerivative("event", form, new AbortController().signal, targets)).resolves.toMatchObject({ status: "completed" });
    expect(requests.at(-1)?.get("relativePath")).toBe("촬영/001.jpg");
    expect(requests.at(-1)?.has("preview")).toBe(scenario !== "ok");
    expect(requests).toHaveLength(scenario === "invalid" ? 2 : 1);
  });

  it("binds signed URLs and final paths to the registered job file and never reads the whole job", async () => {
    const small = await jpeg(480);
    const large = await jpeg(1600);
    const eventId = "event-1";
    const jobId = "job-1";
    const job = { id: jobId, event_id: eventId, layout: "project", status: "uploading" };
    const context = { params: Promise.resolve({ eventId, jobId }) };
    const signed: string[] = [];
    const transitions: string[] = [];
    let image: Record<string, unknown> | null = null;
    const db = createClient("https://mock.invalid", "test-only", { global: { fetch: async (input, init) => {
      const { pathname, searchParams } = new URL(String(input));
      if (pathname.endsWith("/person_select_upload_jobs")) return Response.json([job]);
      if (pathname.endsWith("/rpc/checkpoint_person_select_upload")) {
        const body = JSON.parse(String(init?.body));
        expect(body.p_path).toBe("A/001.jpg");
        transitions.push(body.p_status);
        return Response.json({ job: { ...job, status: body.p_status }, fileId: "file-1", fileStatus: body.p_status });
      }
      if (pathname.includes("/object/upload/sign/")) {
        signed.push(pathname.split("/").at(-1)!);
        return Response.json({ url: pathname.slice("/storage/v1".length) + "?token=temp" });
      }
      if (pathname.endsWith("/person_select_events")) return Response.json([{ id: eventId, access_mode: "project_shared" }]);
      if (pathname.endsWith("/person_select_upload_job_files")) {
        expect(searchParams.get("relative_path")).toBe("eq.A/001.jpg");
        return Response.json([{ id: "file-1", status: "uploading" }]);
      }
      if (pathname.endsWith("/person_select_images")) {
        if (init?.method === "POST") image = JSON.parse(String(init.body));
        return Response.json([]);
      }
      throw new Error("Unexpected request " + pathname);
    } } });
    vi.mocked(getSupabaseAdmin).mockReturnValue(db as ReturnType<typeof getSupabaseAdmin>);
    const base = "http://localhost/api/person-select/event-1";
    const start = await PATCH(new NextRequest(base + "/upload-jobs/job-1", {
      method: "PATCH", body: JSON.stringify({ action: "file_uploading", relativePath: "A/001.jpg", direct: true }),
    }), context);
    expect(await start.json()).toMatchObject({ ok: true, targets: { thumb: expect.stringContaining("token=temp") } });
    expect(signed.sort()).toEqual(["file-1_preview.jpg", "file-1_thumb.jpg"]);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mock.invalid");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      expect(new Headers(init.headers).get("range")).toBe("bytes=0-16383");
      const data = url.endsWith("_thumb.jpg") ? small : large;
      return new Response(new Uint8Array(data), { status: 206, headers: { "Content-Type": "image/jpeg", "Content-Range": `bytes 0-${data.length - 1}/${data.length}` } });
    }));
    const body = new FormData();
    for (const [name, value] of Object.entries({ layout: "project", direct: "true", relativePath: "A/001.jpg", uploadJobId: jobId, thumbPath: "wrong.jpg" })) body.set(name, value);
    const result = await POST(new NextRequest(base + "/local-import", { method: "POST", body }), context);
    expect(await result.json()).toMatchObject({ ok: true, job: { status: "completed" } });
    expect(image).toMatchObject({ id: "file-1", thumb_path: "event-1/file-1_thumb.jpg", preview_path: "event-1/file-1_preview.jpg" });
    expect(transitions).toEqual(["uploading", "completed"]);
  });

  it("rejects oversized files, malformed JPEGs and oversized thumbnails", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mock.invalid");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-only");
    for (const [bytes, size] of [[await jpeg(480), 4000000], [Buffer.from("bad"), 3], [await jpeg(481), 2000]] as const) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(bytes), {
        status: 206, headers: { "Content-Type": "image/jpeg", "Content-Range": `bytes 0-${bytes.length - 1}/${size}` },
      })));
      await expect(validateDirectOriginalUpload("event", "file")).rejects.toThrow();
    }
  });
});

it("renders Mac Studio derivatives from one rotated image without upscaling", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "original-render-"));
  try {
    const source = path.join(dir, "source.jpg");
    await sharp(await jpeg(2400)).withMetadata({ orientation: 6 }).toFile(source);
    const { preview, thumb, metadata } = await renderOriginalDerivatives(source);
    expect(metadata.width).toBe(2400);
    expect(await sharp(preview).metadata()).toMatchObject({ height: 1600, format: "jpeg" });
    expect(await sharp(thumb).metadata()).toMatchObject({ height: 480, format: "jpeg" });
    await sharp(await jpeg(20)).toFile(source);
    const tiny = await renderOriginalDerivatives(source);
    expect(await sharp(tiny.thumb).metadata()).toMatchObject({ width: 20, height: 10 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
