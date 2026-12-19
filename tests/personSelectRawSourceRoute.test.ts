import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/person-select/[eventId]/raw-source/route";
import { isAdminSession } from "@/lib/passkey";
import { originalManifestFingerprint } from "@/lib/person-select/server/originalManifest";
import { getSupabaseAdmin } from "@/lib/supabase";
import { MemoryQuery, type MemoryTables } from "./helpers/memorySupabase";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => undefined }));
vi.mock("@/lib/passkey", () => ({ isAdminSession: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: vi.fn() }));
vi.mock("@/lib/remoteWorkerAuth", () => ({ getConfiguredWorkerId: () => "studio" }));

const eventId = "10000000-0000-4000-8000-000000000001";
const otherId = "10000000-0000-4000-8000-000000000002";
const path = "root-1/촬영/JPG/개인사진".normalize("NFD");
const files = [
  { id: "a", relativePath: "가람/셔츠/A.JPG", size: 42 },
  { id: "b", relativePath: "누리/정장/B.JPG", size: null },
];

async function post(source = path, previous: string | null = null, id = eventId) {
  const request = new NextRequest(`https://example.test/api/person-select/${id}/raw-source`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source_relative_path: source, previous_source_relative_path: previous }),
  });
  return POST(request, { params: Promise.resolve({ eventId: id }) });
}

function fixture({ previous = null, online = true, result = {}, onVerify }: {
  previous?: string | null;
  online?: boolean;
  result?: Record<string, unknown>;
  onVerify?: (tables: MemoryTables) => void;
} = {}) {
  const tables: MemoryTables = {
    person_select_events: [
      { id: eventId, source_relative_path: previous, raw_match_result: null, raw_matched_at: null },
      { id: otherId, source_relative_path: null },
    ],
    person_select_images: [
      ...files.map(({ id, relativePath }) => ({ event_id: eventId, id, source_rel_path: relativePath })),
      { event_id: otherId, id: "other", source_rel_path: "other.JPG" },
    ],
    person_select_upload_job_files: [
      { event_id: eventId, id: "upload-a", image_id: "a", relative_path: files[0].relativePath, file_size: 42, status: "completed" },
    ],
    remote_workers: [{ worker_id: "studio", last_seen_at: online ? new Date().toISOString() : null, nas_connected: true }],
    remote_jobs: [],
  };
  const db = {
    from(table: string) {
      const job = tables.remote_jobs[0];
      if (table === "remote_jobs" && job?.status === "QUEUED") {
        onVerify?.(tables);
        job.status = "COMPLETED";
        job.result = {
          mode: "person-select-originals", eventId, path, total: files.length, verifiedCount: files.length,
          fingerprint: originalManifestFingerprint(files), ...result,
        };
      }
      return new class extends MemoryQuery {
        is(key: string, value: unknown) { return this.eq(key, value); }
        not(key: string, _op: string, value: unknown) {
          return this.in(key, tables[table].map((row) => row[key]).filter((item) => item !== value));
        }
        async range(from: number, to: number) {
          const { data, error } = await this;
          return { data: data.slice(from, to + 1), error };
        }
      }(tables, table);
    },
  };
  vi.mocked(getSupabaseAdmin).mockReturnValue(db as unknown as ReturnType<typeof getSupabaseAdmin>);
  return tables;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(isAdminSession).mockReturnValue(true);
});

describe("admin JPG source connection for RAW matching", () => {
  it("requires an admin session before accessing project data", async () => {
    vi.mocked(isAdminSession).mockReturnValue(false);
    expect((await post()).status).toBe(401);
    expect(getSupabaseAdmin).not.toHaveBeenCalled();
  });

  it.each(["", "root-1", "/Volumes/JPG", "other/JPG", "root-1/../JPG", "root-1/a/./JPG", "root-1/a\\JPG"])(
    "rejects an unsafe or unscoped folder %j before contacting the worker", async (folder) => {
      expect((await post(folder)).status).toBe(400);
      expect(getSupabaseAdmin).not.toHaveBeenCalled();
    },
  );

  it("links only the requested project after verifying every JPG and never starts a RAW or import job", async () => {
    const tables = fixture();
    const response = await post();
    expect(await response.json()).toMatchObject({ ok: true, source_relative_path: path, verifiedCount: 2 });
    expect(tables.person_select_events.map((row) => row.source_relative_path)).toEqual([path, null]);
    expect(tables.remote_jobs).toEqual([expect.objectContaining({
      action: "PERSON_SELECT_LIST_FOLDER", target_worker: "studio",
      payload: expect.objectContaining({ remote_path: path, verify_originals_for: eventId }),
    })]);
  });

  it.each([
    [{ path: "root-0/다른폴더" }, 502], [{ eventId: otherId }, 502], [{ mode: "find" }, 502],
    [{ fingerprint: "stale" }, 409], [{ verifiedCount: 1 }, 422], [{ verifiedCount: 3 }, 502],
    [{ total: 0, verifiedCount: 0 }, 409],
  ] as const)("refuses mismatched verification %j and retains the previous folder", async (result, status) => {
    const previous = "root-1/기존";
    const tables = fixture({ previous, result });
    const response = await post(path, previous);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ ok: false, error: expect.any(String) });
    expect(tables.person_select_events[0].source_relative_path).toBe(previous);
  });

  it("retains the original folder while there are outstanding XMP changes to undo", async () => {
    const previous = "root-1/기존";
    const tables = fixture({ previous });
    tables.person_select_events[0].raw_match_result = { mode: "mark", markedSidecars: ["photo.xmp"] };
    const response = await post(path, previous);
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("로우 셀렉");
    expect(tables.remote_jobs).toEqual([]);
    expect(tables.person_select_events[0].source_relative_path).toBe(previous);
  });

  it("rejects a stale connection before scheduling verification", async () => {
    const tables = fixture({ previous: "root-1/새폴더" });
    expect((await post()).status).toBe(409);
    expect(tables.remote_jobs).toEqual([]);
    expect(tables.person_select_events[0].source_relative_path).toBe("root-1/새폴더");
  });

  it("does not replace a folder another admin connected during verification", async () => {
    const tables = fixture({ onVerify: (state) => { state.person_select_events[0].source_relative_path = "root-1/새폴더"; } });
    expect((await post()).status).toBe(409);
    expect(tables.person_select_events[0].source_relative_path).toBe("root-1/새폴더");
  });

  it("does not update the folder if RAW history changes during verification", async () => {
    const tables = fixture({ onVerify: (state) => { state.person_select_events[0].raw_matched_at = "2026-12-01T00:00:00Z"; } });
    expect((await post()).status).toBe(409);
    expect(tables.person_select_events[0].source_relative_path).toBeNull();
  });

  it("does not enqueue a job or save an unverified path when the worker is offline", async () => {
    const tables = fixture({ online: false });
    expect((await post()).status).toBe(409);
    expect(tables.remote_jobs).toEqual([]);
    expect(tables.person_select_events[0].source_relative_path).toBeNull();
  });
});
