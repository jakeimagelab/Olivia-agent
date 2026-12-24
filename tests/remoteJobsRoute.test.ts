import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  inserted: [] as Array<Record<string, unknown>>,
  worker: null as { last_seen_at: string; nas_connected: boolean } | null,
  lookedUp: [] as string[],
}));

vi.mock("@/lib/passkey", () => ({ isAdminSession: () => true }));
vi.mock("@/lib/supabase", () => ({
  getSupabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        eq: (_field: string, id: string) => ({
          maybeSingle: async () => {
            state.lookedUp.push(id);
            return { data: state.worker, error: null };
          },
        }),
      }),
      insert: (row: Record<string, unknown>) => {
        state.inserted.push(row);
        return {
          select: () => ({
            single: async () => ({
              data: {
                id: "018e2f30-92af-78b1-8f21-67f4404f5027",
                created_at: "2026-09-22T22:08:00.000Z",
                ...row,
              },
              error: null,
            }),
          }),
        };
      },
    }),
  }),
}));

async function postListFolder(payload: Record<string, unknown>) {
  const { POST } = await import("@/app/api/remote-jobs/route");
  return POST(new NextRequest("http://localhost/api/remote-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "LIST_FOLDER", payload }),
  }));
}

async function postJob(action: string, targetWorker: string) {
  const { POST } = await import("@/app/api/remote-jobs/route");
  return POST(new NextRequest("http://localhost/api/remote-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action,
      target_worker: targetWorker,
      payload: action === "VIDEO_INTERVIEW_ANALYZE"
        ? { source_relative_path: "촬영/인터뷰" }
        : action === "PHOTO_SORT"
          ? { source_folder: "촬영/프로젝트" }
          : {},
    }),
  }));
}

async function postPersonSelectImport(payload: Record<string, unknown>) {
  const { POST } = await import("@/app/api/remote-jobs/route");
  return POST(new NextRequest("http://localhost/api/remote-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "PERSON_SELECT_IMPORT", payload }),
  }));
}

async function postRawMatchCopy(payload: Record<string, unknown>) {
  const { POST } = await import("@/app/api/remote-jobs/route");
  return POST(new NextRequest("http://localhost/api/remote-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "PHOTO_RAW_MATCH_COPY", payload }),
  }));
}

beforeEach(() => {
  state.inserted.length = 0;
  state.worker = null;
  state.lookedUp.length = 0;
  vi.stubEnv("OLIVIA_WORKER_ID", "jake-macstudio-01");
  vi.stubEnv("OLIVIA_WORKER_IDS", "jake-macstudio-01,jake-macbookpro-01");
});

describe("POST /api/remote-jobs worker targeting", () => {
  it("queues an allowed video job for MacBook Pro", async () => {
    const response = await postJob("VIDEO_INTERVIEW_ANALYZE", "jake-macbookpro-01");

    expect(response.status).toBe(200);
    expect(state.inserted[0]).toMatchObject({
      action: "VIDEO_INTERVIEW_ANALYZE",
      target_worker: "jake-macbookpro-01",
    });
  });

  it("rejects an unknown target worker", async () => {
    const response = await postJob("VIDEO_INTERVIEW_ANALYZE", "unknown-worker");

    expect(response.status).toBe(400);
    expect(state.inserted).toHaveLength(0);
  });

  it("rejects a photo pipeline action for MacBook Pro", async () => {
    const response = await postJob("PHOTO_SORT", "jake-macbookpro-01");

    expect(response.status).toBe(400);
    expect(state.inserted).toHaveLength(0);
  });
});

describe("checked RAW job admission", () => {
  async function postCheckedRawMatch(sourceKind: "nas" | "local", relativePath = "1118_자람한방/JPG전체") {
    const { POST } = await import("@/app/api/remote-jobs/route");
    return POST(new NextRequest("http://localhost/api/remote-jobs", {
      method: "POST",
      body: JSON.stringify({
        action: "PHOTO_BRIDGE_RAW_CHECKED",
        ...(sourceKind === "local" ? { target_worker: "jake-macbookpro-01" } : {}),
        payload: { mode: "preview", sourceKind, outputFolder: "Selected_RAW",
          jpgRoot: { projectKey: "fixture", folderName: "JPG전체", relativePath },
          selectedJpgs: [{ name: "A.JPG", relativePath: "A.JPG", size: 1234, captureTimeMs: null }],
        },
      }),
    }));
  }

  it("returns a reason and never queues a checked RAW job for an offline MacBook", async () => {
    const response = await postCheckedRawMatch("local");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ ok: false, error: expect.stringContaining("맥북 Olivia Worker를 켜 주세요") });
    expect(state.lookedUp).toEqual(["jake-macbookpro-01"]);
    expect(state.inserted).toEqual([]);
  });

  it("queues a NAS RAW job on the primary Mac Studio worker", async () => {
    state.worker = { last_seen_at: new Date().toISOString(), nas_connected: true };
    const response = await postCheckedRawMatch("nas");
    expect(response.status).toBe(200);
    expect(state.lookedUp).toEqual(["jake-macstudio-01"]);
    expect(state.inserted[0]).toMatchObject({ status: "QUEUED", target_worker: "jake-macstudio-01", payload: { sourceKind: "nas" } });
  });

  it("does not queue a NAS copy when the worker reports the NAS is disconnected", async () => {
    state.worker = { last_seen_at: new Date().toISOString(), nas_connected: false };
    const response = await postCheckedRawMatch("nas", "Volumes/BackUp(RAID)/Projects/1118_자람한방/JPG전체");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ ok: false, error: "맥스튜디오에 NAS(BackUp(RAID))가 연결돼 있지 않아요. Finder에서 연결한 뒤 다시 시도해 주세요" });
    expect(state.inserted).toEqual([]);
  });

  it("still queues work inside the Mac Studio when only the NAS is disconnected", async () => {
    state.worker = { last_seen_at: new Date().toISOString(), nas_connected: false };
    const response = await postCheckedRawMatch("nas");
    expect(response.status).toBe(200);
    expect(state.inserted).toHaveLength(1);
  });
});

describe("POST /api/remote-jobs LIST_FOLDER root contract", () => {
  it.each([
    ["omitted", {}],
    ["null", { remote_path: null }],
    ["empty", { remote_path: "" }],
    ["explicit", { root: true }],
  ])("queues %s remote_path as the Workstation root", async (_label, payload) => {
    const response = await postListFolder(payload);

    expect(response.status).toBe(200);
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0]).toMatchObject({
      action: "LIST_FOLDER",
      payload: { root: true },
      status: "QUEUED",
    });
  });

  it("rejects an explicit root combined with a child path", async () => {
    const response = await postListFolder({ root: true, remote_path: "0911_WINF" });

    expect(response.status).toBe(400);
    expect(state.inserted).toHaveLength(0);
  });

  it.each([
    ["non-string", { remote_path: 42 }],
    ["absolute", { remote_path: "/Volumes/Workstation" }],
    ["traversal", { remote_path: "../outside" }],
  ])("rejects a %s remote_path before a job is queued", async (_label, payload) => {
    const response = await postListFolder(payload);

    expect(response.status).toBe(400);
    expect(state.inserted).toHaveLength(0);
  });
});

describe("POST /api/remote-jobs PERSON_SELECT_IMPORT layout contract", () => {
  it.each(["person-folders", "project"] as const)("queues %s without school mappings", async (layout) => {
    const response = await postPersonSelectImport({
      event_id: "018e2f30-92af-78b1-8f21-67f4404f5027",
      source_relative_path: "root-0/1026_푸른안과/JPG전체/프로필",
      layout,
    });

    expect(response.status).toBe(200);
    expect(state.inserted).toHaveLength(1);
    expect(state.inserted[0]).toMatchObject({
      action: "PERSON_SELECT_IMPORT",
      payload: {
        event_id: "018e2f30-92af-78b1-8f21-67f4404f5027",
        source_relative_path: "root-0/1026_푸른안과/JPG전체/프로필",
        layout,
      },
      status: "QUEUED",
    });
  });

  it("still requires mappings for the school layout", async () => {
    const response = await postPersonSelectImport({
      event_id: "018e2f30-92af-78b1-8f21-67f4404f5027",
      source_relative_path: "root-0/학교전달",
      layout: "school",
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "가져오기 항목 매핑이 올바르지 않습니다." });
    expect(state.inserted).toHaveLength(0);
  });
});

describe("POST /api/remote-jobs PHOTO_RAW_MATCH_COPY contract", () => {
  it("속성 검증 표본과 JPG 이동 정보를 Mac Studio 기본 워커에만 전달한다", async () => {
    const response = await postRawMatchCopy({
      rawRoot: { projectKey: "1114-서울", folderName: "1114_서울예방치과교실", kind: "raw" },
      jpgRoot: { projectKey: "1114-서울", folderName: "단체사진", relativePath: "JPG전체/단체사진", kind: "jpg" },
      items: [{
        rawPath: "A.CR2",
        destDir: "Selected_RAW",
        rawAction: "copy",
        rawExpectedSize: 1234,
        rawExpectedCaptureTimeMs: null,
        jpgPath: "A.JPG",
        jpgDestDir: "1차보정본",
        jpgExpectedSize: 456,
        jpgExpectedCaptureTimeMs: null,
      }],
      logRows: [],
      openOutput: true,
    });

    expect(response.status).toBe(200);
    expect(state.inserted[0]).toMatchObject({
      action: "PHOTO_RAW_MATCH_COPY",
      target_worker: "jake-macstudio-01",
      payload: {
        rawRoot: { projectKey: "1114-서울", folderName: "1114_서울예방치과교실", kind: "raw" },
        jpgRoot: { projectKey: "1114-서울", folderName: "단체사진", relativePath: "JPG전체/단체사진", kind: "jpg" },
        openOutput: true,
      },
      status: "QUEUED",
    });
  });

  it("JPG 이동 표본 정보가 빠지면 job을 만들지 않는다", async () => {
    const response = await postRawMatchCopy({
      rawRoot: { projectKey: "1114-서울", folderName: "1114_서울예방치과교실", kind: "raw" },
      jpgRoot: { projectKey: "1114-서울", folderName: "단체사진", relativePath: "JPG전체/단체사진", kind: "jpg" },
      items: [{
        rawPath: "A.CR2",
        destDir: "Selected_RAW",
        rawExpectedSize: 1234,
        rawExpectedCaptureTimeMs: null,
        jpgPath: "A.JPG",
        jpgDestDir: "1차보정본",
      }],
      logRows: [],
    });

    expect(response.status).toBe(400);
    expect(state.inserted).toHaveLength(0);
  });
});
