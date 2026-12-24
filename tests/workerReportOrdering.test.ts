import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const state = vi.hoisted(() => ({
  operations: [] as string[],
  action: "PHOTO_CLASSIFY_WORK",
  syncError: false,
  authorizedWorker: "test-worker",
  jobWorker: "test-worker",
  workerUpserts: [] as Array<Record<string, unknown>>,
}));

async function recordProjectSync() {
  state.operations.push("photo-project-sync");
  if (state.syncError) throw new Error("project sync failed");
}

function filterResult(row: Record<string, unknown>) {
  let targetWorker: string | null = null;
  const filter = {
    eq: (column: string, value: unknown) => {
      if (column === "target_worker" && typeof value === "string") targetWorker = value;
      return filter;
    },
    select: () => filter,
    maybeSingle: async () => ({ data: targetWorker && targetWorker !== state.jobWorker ? null : row, error: null }),
  };
  return filter;
}

vi.mock("@/lib/remoteWorkerAuth", () => ({
  authorizeWorker: () => state.authorizedWorker,
}));

vi.mock("@/lib/supabase", () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      if (table === "remote_workers") {
        return { upsert: async (row: Record<string, unknown>) => { state.workerUpserts.push(row); return { error: null }; } };
      }
      if (table !== "remote_jobs") throw new Error(`Unexpected table: ${table}`);
      return {
        select: () => filterResult({
          id: "job-1",
          status: "RUNNING",
          action: state.action,
          payload: { project_id: "project-1", work_relative_path: "0922_test_os" },
        }),
        update: (patch: Record<string, unknown>) => {
          if (patch.status === "COMPLETED" || patch.status === "FAILED") {
            state.operations.push("remote-job-terminal-update");
          } else {
            state.operations.push("remote-job-running-update");
          }
          return filterResult({
            id: "job-1",
            status: patch.status,
            action: state.action,
            payload: { project_id: "project-1", work_relative_path: "0922_test_os" },
          });
        },
      };
    },
  }),
}));

vi.mock("@/lib/photo-storage/mergeSync", () => ({
  syncPhotoMergeProject: recordProjectSync,
}));
vi.mock("@/lib/photo-storage/copySync", () => ({
  syncPhotoStageProject: recordProjectSync,
}));
vi.mock("@/lib/photo-storage/classificationSync", () => ({
  syncPhotoClassificationProject: recordProjectSync,
}));
vi.mock("@/lib/photo-storage/shootingProgress", () => ({
  syncRawMatchWorkflow: recordProjectSync,
}));

async function report(status: "RUNNING" | "COMPLETED", extra: Record<string, unknown> = {}) {
  const { POST } = await import("@/app/api/worker/report/route");
  return POST(new NextRequest("http://localhost/api/worker/report", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      job_id: "job-1",
      status,
      ...extra,
      ...(status === "RUNNING"
        ? { progress: { stage: "ORGANIZING", current: 1, total: 2, message: "분류 중" } }
        : { result: { ok: true, status: "CLASSIFY_COMPLETED", jpgCount: 2, sceneCount: 1 } }),
    }),
  }));
}

beforeEach(() => {
  state.operations.length = 0;
  state.workerUpserts.length = 0;
  state.action = "PHOTO_CLASSIFY_WORK";
  state.syncError = false;
  state.authorizedWorker = "test-worker";
  state.jobWorker = "test-worker";
});

describe("POST /api/worker/report NAS 연결", () => {
  it("LIST_FOLDER가 성공해도 NAS가 연결됐다고 저장하지 않는다", async () => {
    state.action = "LIST_FOLDER";
    expect((await report("COMPLETED")).status).toBe(200);
    expect(state.workerUpserts.length).toBeGreaterThan(0);
    for (const row of state.workerUpserts) expect(row.nas_connected).not.toBe(true);
  });

  it.each([true, false])("워커가 확인해 보낸 값(%s)을 그대로 저장한다", async (connected) => {
    state.action = "LIST_FOLDER";
    await report("COMPLETED", { nas_connected: connected });
    expect(state.workerUpserts.at(-1)).toMatchObject({ nas_connected: connected });
  });
});

describe("POST /api/worker/report photo lifecycle ordering", () => {
  it.each(["PHOTO_PREPARE_SOURCE", "PHOTO_STAGE_JPG", "PHOTO_CLASSIFY_WORK", "PHOTO_RAW_MATCH"])(
    "synchronizes %s project state before making the remote job terminal",
    async (action) => {
      state.action = action;

      const response = await report("COMPLETED");

      expect(response.status).toBe(200);
      expect(state.operations).toEqual([
        "photo-project-sync",
        "remote-job-terminal-update",
      ]);
    },
  );

  it("keeps RUNNING progress observational after the active-job fence exists", async () => {
    const response = await report("RUNNING");

    expect(response.status).toBe(200);
    expect(state.operations).toEqual([
      "remote-job-running-update",
      "photo-project-sync",
    ]);
  });

  it("keeps the remote job active when terminal project synchronization fails", async () => {
    state.syncError = true;

    const response = await report("COMPLETED");

    expect(response.status).toBe(500);
    expect(state.operations).toEqual(["photo-project-sync"]);
  });

  it("rejects a report for a job owned by another worker", async () => {
    state.authorizedWorker = "other-worker";

    const response = await report("COMPLETED");

    expect(response.status).toBe(404);
    expect(state.operations).toEqual([]);
  });
});
