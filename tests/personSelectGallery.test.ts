import { NextRequest } from "next/server";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPersonSelectSession, PERSON_SELECT_COOKIE } from "@/lib/person-select/session";
import { PERSON_SELECT_BUCKET } from "@/lib/person-select/server";
import { GET as getGallery } from "@/app/api/pick/[eventSlug]/gallery/route";
import { GET as getOriginals } from "@/app/api/pick/[eventSlug]/gallery/download-urls/route";
import { GET as pollArchive, POST as prepareArchive } from "@/app/api/pick/[eventSlug]/gallery/download/route";
import { GET as getReviewOriginals } from "@/app/api/pick/[eventSlug]/deliveries/download-urls/route";
import { POST as login } from "@/app/api/pick/[eventSlug]/login/route";
import { galleryDeliveryArchivePrefix } from "@/lib/person-select/deliveryNasDownload";
import { importPersonSelectDeliveries } from "@/scripts/person-select-delivery-import";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  rpc: vi.fn(),
  signedUrls: vi.fn(),
  signedUrl: vi.fn(),
  uploads: vi.fn(),
  photosDirectory: "",
}));

vi.mock("@/lib/person-select/sourceRoots", () => ({
  resolvePersonSelectSourcePath: async () => ({ root: {}, canonicalPath: state.photosDirectory, relativePath: "infinity" }),
  toPersonSelectVirtualPath: (_root: unknown, relativePath: string) => `root-0/${relativePath}`,
}));
vi.mock("@/lib/supabase", () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => query(table),
    rpc: state.rpc,
    storage: { getBucket: async () => ({ data: { public: false, allowed_mime_types: ["image/jpeg", "application/json"] } }),
      from: (bucket: string) => ({
      createSignedUrls: (paths: string[], seconds: number) => state.signedUrls(bucket, paths, seconds),
      createSignedUrl: (path: string, seconds: number, options?: unknown) => state.signedUrl(bucket, path, seconds, options),
      upload: (path: string) => state.uploads(path),
    }) },
  }),
}));

function query(table: string) {
  type Row = Record<string, unknown>;
  const filters: ((row: Row) => boolean)[] = [];
  let values: Row[] | undefined;
  let patch: Row | undefined;
  let start = 0;
  let end: number | undefined;
  const field = (row: Row, key: string) => {
    const [name, nested] = key.split("->>");
    return nested ? (row[name] as Row | null)?.[nested] : row[name];
  };
  const run = () => {
    const rows = state.tables[table] ?? (state.tables[table] = []);
    if (values) {
      const inserts = values.map((row) => ({ id: ids.job, uploaded_at: today, ...row }));
      rows.push(...inserts);
      return { data: inserts, error: null, count: inserts.length };
    }
    const matched = rows.filter((row) => filters.every((filter) => filter(row))).slice(start, end);
    if (patch) for (const row of matched) Object.assign(row, patch);
    return { data: matched, error: null, count: matched.length };
  };
  const single = async () => {
    const { data, ...rest } = run();
    return { data: data[0] ?? null, ...rest };
  };
  const builder = {
    select: () => builder,
    eq: (key: string, value: unknown) => { filters.push((row) => field(row, key) === value); return builder; },
    is: (key: string, value: unknown) => { filters.push((row) => field(row, key) === value); return builder; },
    not: (key: string, _: string, value: unknown) => { filters.push((row) => field(row, key) !== value); return builder; },
    in: (key: string, options: unknown[]) => { filters.push((row) => options.includes(field(row, key))); return builder; },
    gte: (key: string, value: string) => { filters.push((row) => String(field(row, key) ?? "") >= value); return builder; },
    order: () => builder,
    range: (from: number, to: number) => { start = from; end = to + 1; return builder; },
    limit: (count: number) => { end = count; return builder; },
    update: (data: Row) => { patch = data; return builder; },
    insert: (data: Row) => { values = [data]; return builder; },
    then: (resolve: (result: ReturnType<typeof run>) => unknown) => Promise.resolve(run()).then(resolve),
    maybeSingle: single,
    single,
  };
  return builder;
}

const uuid = (n: number) => `01ab2345-6789-4abc-8def-${String(n).padStart(12, "0")}`;
const ids = {
  event: uuid(1), a: uuid(2), b: uuid(3), aPortrait: uuid(4), aCloseup: uuid(5),
  bPortrait: uuid(6), bCloseup: uuid(7), group: uuid(8), speaker: uuid(9), sketch: uuid(10), review: uuid(11), job: uuid(12),
};
const now = Date.parse("2026-12-01T12:00:00Z");
const slug = "infinity";
const context = { params: Promise.resolve({ eventSlug: slug }) };
const today = new Date(now).toISOString();
const publishedAt = new Date(now - 86_400_000).toISOString();
const originalPath = (id: string) => `${ids.event}/deliveries/${id}/v1/original.jpg`;
const previewPath = (id: string) => `${ids.event}/deliveries/${id}/v1/preview.jpg`;
const request = (suffix = "", personId: string | null = ids.a) => new NextRequest(
  `https://gallery.example/api/pick/${slug}/gallery${suffix}`,
  { headers: personId ? { cookie: `${PERSON_SELECT_COOKIE}=${createPersonSelectSession(personId, ids.event)}` } : {} },
);
const postRequest = (suffix: string, personId: string) => new NextRequest(request(suffix, personId), { method: "POST" });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  vi.stubEnv("PERSON_SELECT_SESSION_SECRET", "gallery-test-secret");
  vi.stubEnv("OLIVIA_WORKER_ID", "gallery-test-worker");
  state.rpc.mockReset().mockResolvedValue({ data: true, error: null });
  state.uploads.mockReset().mockResolvedValue({ data: {}, error: null });
  state.signedUrls.mockReset().mockImplementation((_, paths: string[]) => ({
    data: paths.map((path) => ({ signedUrl: `https://storage.example/signed/${path}` })), error: null,
  }));
  state.signedUrl.mockReset().mockImplementation((_, path: string) => ({
    data: { signedUrl: `https://storage.example/signed/${path}` }, error: null,
  }));
  const rows = [
    [ids.aPortrait, ids.a, "portrait"], [ids.aCloseup, ids.a, "closeup"],
    [ids.bPortrait, ids.b, "portrait"], [ids.bCloseup, ids.b, "closeup"],
    [ids.group, null, "group"], [ids.speaker, null, "speaker"], [ids.sketch, null, "sketch"], [ids.review, ids.a, null],
  ].map(([id, person_id, delivery_kind], index) => ({
    id, event_id: ids.event, person_id, delivery_kind, group_label: null,
    display_name: `frame-${index + 1}.JPG`, current_version: 1, sort_order: index,
  }));
  state.tables = {
    person_select_events: [{
      id: ids.event, slug, title: "인피니티", access_mode: "project_shared",
      delivery_mode: "gallery", delivery_published_at: publishedAt,
      delivery_retention_days: 30, delivery_state: "none",
      brand_settings: { tagline: "Know First,\nOwn Next", pinMode: "phone" },
      source_relative_path: "/Volumes/gallery-test-folder",
    }],
    person_select_people: [
      { id: ids.a, event_id: ids.event, display_name: "참석자 A", login_name: "참석자 A", pin_code: "0021", delivery_state: "none" },
      { id: ids.b, event_id: ids.event, display_name: "참석자 B", login_name: "참석자 B", pin_code: "0022", delivery_state: "none" },
    ],
    person_select_deliveries: rows,
    person_select_delivery_versions: rows.map(({ id }) => ({
      delivery_id: id, version: 1, storage_path_original: originalPath(String(id)), storage_path_preview: previewPath(String(id)),
    })),
    remote_workers: [{ worker_id: "gallery-test-worker", last_seen_at: today }],
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("event gallery API", () => {
  it("reuses the name/PIN login and requires a valid event session before listing or signing", async () => {
    expect((await getGallery(request("", null), context)).status).toBe(401);
    expect((await getOriginals(request("/download-urls?scope=group", null), context)).status).toBe(401);
    expect(state.signedUrls).not.toHaveBeenCalled();
    expect(state.signedUrl).not.toHaveBeenCalled();
    const response = await login(new NextRequest(`https://gallery.example/api/pick/${slug}/login`, {
      method: "POST", body: JSON.stringify({ name: "참석자 A", pin: "0021" }),
    }), context);
    expect(response.status).toBe(200);
    const setCookie = response.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("HttpOnly");
    const loggedIn = new NextRequest(request().url, { headers: { cookie: setCookie.split(";")[0] } });
    expect((await (await getGallery(loggedIn, context)).json()).viewer).toEqual({ displayName: "참석자 A" });
  });

  it("lists only the attendee's own portraits and closeups and signs only current preview objects", async () => {
    const response = await getGallery(request(), context);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const body = await response.json();
    expect(body.mine.map((row: { id: string }) => row.id)).toEqual([ids.aPortrait, ids.aCloseup]);
    expect(body.shared.map((row: { id: string }) => row.id)).toEqual([ids.group, ids.speaker, ids.sketch]);
    expect(body.shared.map((row: { downloadable: boolean }) => row.downloadable)).toEqual([true, false, false]);
    expect(body.event).toEqual({ title: "인피니티", brand_settings: { tagline: "Know First,\nOwn Next" } });
    expect(JSON.stringify(body)).not.toMatch(/source_relative_path|storage_path_|original\.jpg|0021/);
    expect(state.signedUrls).toHaveBeenCalledWith(
      PERSON_SELECT_BUCKET, [ids.aPortrait, ids.aCloseup, ids.group, ids.speaker, ids.sketch].map(previewPath), 3600,
    );
    expect(state.signedUrl).not.toHaveBeenCalled();
  });

  it("does not turn a mismatched storage reference into a signed URL", async () => {
    const version = state.tables.person_select_delivery_versions.find((row) => row.delivery_id === ids.speaker)!;
    version.storage_path_preview = originalPath(ids.bPortrait);
    const body = await (await getGallery(request(), context)).json();
    expect(body.shared.find((row: { id: string }) => row.id === ids.speaker).preview_url).toBeNull();
    expect(state.signedUrls.mock.calls[0][1]).not.toContain(originalPath(ids.bPortrait));
    state.tables.person_select_delivery_versions[0].storage_path_original = originalPath(ids.bPortrait);
    expect((await getOriginals(request(`/download-urls?deliveryId=${ids.aPortrait}`), context)).status).toBe(503);
    expect(state.signedUrl).not.toHaveBeenCalled();
  });

  it.each([ids.bPortrait, ids.bCloseup, ids.speaker, ids.sketch, ids.review])(
    "refuses another person's or a view-only photo (%s) in direct and NAS download endpoints",
    async (deliveryId) => {
      expect((await getOriginals(request(`/download-urls?deliveryId=${deliveryId}`), context)).status).toBe(403);
      expect((await prepareArchive(postRequest(`/download?deliveryId=${deliveryId}`, ids.a), context)).status).toBe(403);
      expect(state.signedUrl).not.toHaveBeenCalled();
      expect(state.tables.remote_jobs).toBeUndefined();
    },
  );

  it("issues group originals to every attendee and bundles only their own personal photos without approval", async () => {
    for (const personId of [ids.a, ids.b]) {
      const group = await getOriginals(request("/download-urls?scope=group", personId), context);
      expect((await group.json()).files.map((file: { id: string }) => file.id)).toEqual([ids.group]);
      const single = await getOriginals(request(`/download-urls?deliveryId=${ids.group}`, personId), context);
      expect(single.status).toBe(200);
    }
    const mine = await getOriginals(request("/download-urls?scope=mine"), context);
    expect((await mine.json()).files.map((file: { id: string }) => file.id)).toEqual([ids.aPortrait, ids.aCloseup]);
    expect(state.tables.person_select_people[0].delivery_state).toBe("none");
    expect(state.signedUrl).not.toHaveBeenCalledWith(PERSON_SELECT_BUCKET, originalPath(ids.speaker), expect.anything(), expect.anything());
  });

  it("expires originals from publication and applies owner extension and purge flags", async () => {
    const event = state.tables.person_select_events[0];
    event.delivery_retention_days = 1;
    expect((await getOriginals(request("/download-urls?scope=mine"), context)).status).toBe(403);
    expect((await getOriginals(request("/download-urls?scope=group"), context)).status).toBe(403);
    expect((await getGallery(request(), context)).status).toBe(200);
    const person = state.tables.person_select_people[0];
    person.delivery_retention_extended_until = new Date(now + 120_000).toISOString();
    const extended = await getOriginals(request("/download-urls?scope=mine"), context);
    expect(extended.status).toBe(200);
    expect((await extended.json()).expiresIn).toBe(120);
    event.delivery_files_purged_at = today;
    expect((await getOriginals(request("/download-urls?scope=mine"), context)).status).toBe(200);
    person.delivery_files_purged_at = today;
    expect((await getOriginals(request("/download-urls?scope=mine"), context)).status).toBe(403);
  });

  it("blocks unpublished galleries and gives 404 for review mode without changing review approval rules", async () => {
    const event = state.tables.person_select_events[0];
    event.delivery_published_at = null;
    expect((await getGallery(request(), context)).status).toBe(403);
    expect((await getOriginals(request("/download-urls?scope=mine"), context)).status).toBe(403);
    event.delivery_published_at = publishedAt;
    expect((await getReviewOriginals(request(), context)).status).toBe(401);
    event.delivery_mode = "review";
    event.access_mode = "individual";
    expect((await getGallery(request(), context)).status).toBe(404);
    expect((await getOriginals(request("/download-urls?scope=mine", null), context)).status).toBe(404);
    expect((await getReviewOriginals(request(), context)).status).toBe(403);
    Object.assign(state.tables.person_select_people[0], { delivery_state: "approved", delivery_approved_at: today });
    const review = await getReviewOriginals(request(), context);
    expect((await review.json()).files.map((file: { id: string }) => file.id)).toEqual([ids.review]);
  });

  it("uses the existing NAS fallback and signs archives only for the matching attendee and file versions", async () => {
    state.tables.person_select_delivery_versions[0].storage_path_original = null;
    const direct = await getOriginals(request(`/download-urls?deliveryId=${ids.aPortrait}`), context);
    expect(direct.status).toBe(503);
    expect(await direct.json()).toMatchObject({ code: "NAS_REQUIRED" });
    const suffix = `/download?deliveryId=${ids.aPortrait}`;
    const prepared = await prepareArchive(postRequest(suffix, ids.a), context);
    expect(prepared.status).toBe(200);
    const job = state.tables.remote_jobs[0];
    expect(job).toMatchObject({
      action: "PERSON_SELECT_GALLERY_DOWNLOAD",
      payload: { gallery_scope: "mine", delivery_id: ids.aPortrait, person_id: ids.a, photo_count: 1 },
    });
    const fingerprint = (job.payload as Record<string, string>).fingerprint;
    const storagePath = `${galleryDeliveryArchivePrefix(ids.event, ids.a, ids.aPortrait)}/${fingerprint}.zip`;
    Object.assign(job, { status: "COMPLETED", result: { storagePath } });
    const poll = `${suffix}&jobId=${ids.job}`;
    expect((await pollArchive(request(poll, ids.b), context)).status).toBe(403);
    const response = await pollArchive(request(poll), context);
    expect(response.status).toBe(200);
    expect((await response.json()).job.downloadUrl).toContain(fingerprint);
    state.tables.person_select_deliveries[0].current_version = 2;
    expect((await pollArchive(request(poll), context)).status).toBe(503);
    expect(state.signedUrl).toHaveBeenCalledTimes(1);
  });
});

describe("event gallery delivery importer", () => {
  it("stores view-only photos without an original and waits for manual assignment before storing an unmatched portrait", async () => {
    const folder = await mkdtemp(join(tmpdir(), "olivia-gallery-import-"));
    state.photosDirectory = folder;
    const progress = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await sharp({ create: { width: 120, height: 180, channels: 3, background: "#130b25" } }).jpeg().toFile(join(folder, "IMG_0131.JPG"));
      const input = { eventId: ids.event, sourceRelativePath: "root-0/infinity", sourceFile: undefined, personId: undefined };
      const sketch = await importPersonSelectDeliveries({ ...input, deliveryKind: "sketch" });
      expect(sketch).toMatchObject({ ok: true, uploadedCount: 1, previewOnlyCount: 1, unassigned: [] });
      const shared = state.tables.person_select_deliveries.at(-1)!;
      expect(shared).toMatchObject({ delivery_kind: "sketch", person_id: null });
      expect(state.uploads.mock.calls.map(([path]) => path)).toEqual([previewPath(String(shared.id))]);
      expect(state.tables.person_select_delivery_versions.at(-1)).toMatchObject({ storage_path_original: null });
      const unmatched = await importPersonSelectDeliveries({ ...input, deliveryKind: "portrait" });
      expect(unmatched).toMatchObject({ uploadedCount: 0, unassigned: [{ deliveryId: "IMG_0131.JPG" }] });
      expect(state.uploads).toHaveBeenCalledTimes(1);
      const matched = await importPersonSelectDeliveries({ ...input, deliveryKind: "portrait", sourceFile: "IMG_0131.JPG", personId: ids.a });
      expect(matched).toMatchObject({ ok: true, uploadedCount: 1, storageOriginalCount: 1, unassigned: [] });
      expect(state.tables.person_select_deliveries.at(-1)).toMatchObject({ person_id: ids.a, delivery_kind: "portrait", link_method: "manual" });
      expect(state.tables.person_select_people[0].delivery_state).toBe("none");
      expect(state.tables.person_select_events[0].delivery_state).toBe("none");
    } finally {
      progress.mockRestore();
      await rm(folder, { recursive: true, force: true });
    }
  });
});
