import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { getSupabaseAdmin } from "@/lib/supabase";
import { isAdminSession } from "@/lib/passkey";
import { loadPersonSelectFolderManifest } from "@/lib/person-select/server/imageRepository";

vi.mock("@/lib/passkey", () => ({ isAdminSession: vi.fn(() => false) }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: vi.fn() }));

import { POST, PUT } from "@/app/api/person-select/[eventId]/local-import/route";
import { POST as createJob } from "@/app/api/person-select/[eventId]/upload-jobs/route";
import { createPersonSelectUploadJob } from "@/lib/person-select/uploadClient";

const context = { params: Promise.resolve({ eventId: "event-1" }) };

describe("person select local import API", () => {
  it("requires an admin session for manifest preparation and image upload", async () => {
    const prepare = await PUT(new NextRequest("http://localhost/api/person-select/event-1/local-import", { method: "PUT" }), context);
    const upload = await POST(new NextRequest("http://localhost/api/person-select/event-1/local-import", { method: "POST" }), context);
    expect(prepare.status).toBe(401);
    expect(upload.status).toBe(401);
  });
});

it("round-trips nested originals through the upload API and shared folder manifest", async () => {
  const rows: { id: string; source_rel_path: string; original_file_name: string }[] = [];
  const objects = new Map<string, Blob>();
  const db = createClient("https://mock.invalid", "unused", {
    global: { fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(String(url));
      if (pathname.endsWith("/bucket/person-select")) {
        return Response.json({ public: false, allowed_mime_types: ["image/jpeg", "application/json"] });
      }
      if (pathname.includes("/storage/v1/object/")) {
        const key = pathname.split("/person-select/").at(-1)!;
        if (init?.method === "POST") {
          objects.set(key, await new Response(init.body).blob());
          return Response.json({ Key: key });
        }
        return objects.has(key) ? new Response(objects.get(key)) :
          Response.json({ statusCode: "404", message: "Object not found" }, { status: 400 });
      }
      if (pathname.endsWith("/person_select_events")) return Response.json([{ id: "event-1", access_mode: "project_shared" }]);
      if (pathname.endsWith("/person_select_people")) return Response.json([]);
      if (pathname.endsWith("/person_select_images")) {
        if (init?.method === "POST") rows.push(JSON.parse(String(init.body)));
        const path = searchParams.get("source_rel_path");
        return Response.json(path ? rows.filter((row) => "eq." + row.source_rel_path === path) : rows);
      }
      throw new Error("Unexpected request to " + pathname);
    } },
  });
  vi.mocked(getSupabaseAdmin).mockReturnValue(db as ReturnType<typeof getSupabaseAdmin>);
  const endpoint = "http://localhost/api/person-select/event-1/local-import";
  vi.mocked(isAdminSession).mockReturnValueOnce(true);
  const foldersOnly = await PUT(new NextRequest(endpoint, {
    method: "PUT", body: JSON.stringify({ layout: "project", files: [], additionalFolders: ["빈 폴더/깊이"] }),
  }), context);
  expect(await foldersOnly.json()).toMatchObject({ ok: true, existingPaths: [] });
  const files = ["A/1차보정본/001.jpg", "B/실내/001.jpg"].map((relativePath) => ({ relativePath, fileName: "001.jpg" }));
  vi.mocked(isAdminSession).mockReturnValueOnce(true);
  const prepare = await PUT(new NextRequest(endpoint, {
    method: "PUT", body: JSON.stringify({ layout: "project", files, additionalFolders: ["B/비움"] }),
  }), context);
  expect(await prepare.json()).toMatchObject({ ok: true, existingPaths: [] });
  const jpeg = await sharp({ create: { width: 4, height: 4, channels: 3, background: "white" } }).jpeg().toBuffer();
  for (const [index, file] of files.entries()) {
    const body = new FormData();
    body.set("layout", "project");
    body.set("relativePath", file.relativePath);
    body.set("sortOrder", String(index + 5000));
    for (const name of ["thumb", "preview"]) body.set(name, new Blob([new Uint8Array(jpeg)], { type: "image/jpeg" }), "001.jpg");
    vi.mocked(isAdminSession).mockReturnValueOnce(true);
    const upload = await POST(new NextRequest(endpoint, { method: "POST", body }), context);
    expect(await upload.json()).toMatchObject({ ok: true });
  }
  expect(rows.map((row) => row.source_rel_path)).toEqual(files.map((file) => file.relativePath));
  expect(objects.size).toBe(5);
  const manifest = await loadPersonSelectFolderManifest(db, "event-1");
  expect(manifest.folders.map(({ path, totalCount }) => [path, totalCount])).toEqual([
    ["A", 1], ["A/1차보정본", 1], ["B", 1], ["B/실내", 1], ["B/비움", 0], ["빈 폴더", 0], ["빈 폴더/깊이", 0],
  ]);
});

it("registers 5,001 paths in a single job including an already imported first batch", async () => {
  const files = Array.from({ length: 5001 }, (_, i) => ({
    relativePath: `촬영/팀${i}/001.jpg`, fileName: "001.jpg", size: 42, lastModified: 19, idempotencyKey: String(i),
  }));
  const stored: { relative_path: string; job_id: string; status: string }[] = [];
  let job: Record<string, unknown> | null = null;
  const db = createClient("https://mock.invalid", "unused", {
    global: { fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(String(url));
      const offset = Number(searchParams.get("offset") || 0);
      const limit = Number(searchParams.get("limit") || 1000);
      if (pathname.endsWith("/rpc/register_person_select_upload_batch")) return Response.json({ code: "PGRST202", message: "Legacy database" }, { status: 404 });
      if (pathname.endsWith("/person_select_events")) return Response.json([{ id: "event-1", title: "촬영" }]);
      if (pathname.endsWith("/person_select_images")) {
        return Response.json(offset ? [] : files.slice(0, 1000).map((file, i) => ({ source_rel_path: file.relativePath, id: String(i) })));
      }
      if (pathname.endsWith("/person_select_upload_jobs")) {
        if (init?.method === "POST") {
          expect(job).toBeNull();
          job = { id: "job", ...JSON.parse(String(init.body)), updated_at: new Date().toISOString() };
          return Response.json(job);
        }
        if (init?.method === "PATCH") {
          job = { ...job, ...JSON.parse(String(init.body)) };
          const single = new Headers(init.headers).get("accept")?.includes("vnd.pgrst.object");
          return Response.json(single ? job : [job]);
        }
        return Response.json(job ? [job] : []);
      }
      if (pathname.endsWith("/person_select_upload_job_files")) {
        if (init?.method === "HEAD") return new Response(null, { headers: { "Content-Range": `*/${stored.length}` } });
        if (init?.method === "POST") {
          stored.push(...JSON.parse(String(init.body)));
          return new Response(null, { status: 201 });
        }
        return Response.json(stored.slice(offset, offset + limit));
      }
      throw new Error("Unexpected request to " + pathname);
    } },
  });
  vi.mocked(getSupabaseAdmin).mockReturnValue(db as ReturnType<typeof getSupabaseAdmin>);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    vi.mocked(isAdminSession).mockReturnValueOnce(true);
    return createJob(new NextRequest("http://localhost" + url, { method: "POST", body: String(init.body) }), context);
  });
  try {
    const result = await createPersonSelectUploadJob({ eventId: "event-1", layout: "project", sourceName: "촬영", files });
    expect(result.job).toMatchObject({ id: "job", total_count: 5001, pending_count: 4001, success_count: 1000 });
    expect(result.completedPaths).toHaveLength(1000);
    expect(stored.map((row) => row.relative_path)).toEqual(files.map((file) => file.relativePath));
    expect(stored.every((row) => row.job_id === "job")).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});
