import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;

const workflow = vi.hoisted(() => ({
  run: { id: "run-1", current_step_key: "shooting" } as Row,
  stepRuns: new Map<string, Row>(),
  advances: [] as Array<Record<string, unknown>>,
  completedTasks: [] as string[],
}));

vi.mock("@/lib/workflowAutomation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/workflowAutomation")>();
  const advanceWorkflow = async (_db: unknown, input: Row) => {
    // completeShoot()가 to_step_key 없이 부르므로(PHASE 3 작업 1-B/3), 실제 getNextWorkflowStep으로
    // 다음 단계를 계산한다 — 기존처럼 backup_sorting을 아무 데서나 하드코딩하지 않는다.
    const toStepKey = input.to_step_key ?? actual.getNextWorkflowStep(input.from_step_key);
    workflow.advances.push({ ...input, to_step_key: toStepKey });
    workflow.run.current_step_key = toStepKey;
    return { skipped: false, from_step_key: input.from_step_key, to_step_key: toStepKey, created: [] };
  };
  const maybeAdvanceWorkflow = async (db: unknown, workflowRunId: string, stepKey: string) => {
    const result = await advanceWorkflow(db, { workflow_run_id: workflowRunId, from_step_key: stepKey, reason: "auto" });
    return { advanced: true as const, result };
  };
  return {
    getWorkflowRun: async () => ({ ...workflow.run }),
    advanceWorkflow,
    maybeAdvanceWorkflow,
    ensureStepRun: async (_db: unknown, workflowRunId: string, stepKey: string, status: string) => {
      const key = `${workflowRunId}:${stepKey}`;
      const existing = workflow.stepRuns.get(key);
      if (existing) return existing;
      const created = { id: `step-${stepKey}`, workflow_run_id: workflowRunId, step_key: stepKey, status };
      workflow.stepRuns.set(key, created);
      return created;
    },
    completeOpenStepTasksForManualSave: async (_db: unknown, _workflowRunId: string, stepKey: string) => {
      workflow.completedTasks.push(stepKey);
    },
    buildNextAction: (stepKey: string) => `next:${stepKey}`,
  };
});

function createDb(initial: Record<string, Row[]>) {
  const tables = Object.fromEntries(Object.entries(initial).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))]));

  function query(table: string, operation: "select" | "update" | "insert", payload?: Row) {
    const filters: Array<(row: Row) => boolean> = [];
    const builder: any = {
      eq(column: string, value: unknown) { filters.push((row) => row[column] === value); return builder; },
      neq(column: string, value: unknown) { filters.push((row) => row[column] !== value); return builder; },
      in(column: string, values: unknown[]) { filters.push((row) => values.includes(row[column])); return builder; },
      select() { return builder; },
      async maybeSingle() {
        const rows = tables[table] ?? [];
        if (operation === "insert") {
          const inserted = { id: payload?.id ?? `${table}-${rows.length + 1}`, ...payload };
          rows.push(inserted);
          return { data: inserted, error: null };
        }
        const matches = rows.filter((row) => filters.every((filter) => filter(row)));
        if (operation === "update") matches.forEach((row) => Object.assign(row, payload));
        return { data: matches[0] ?? null, error: null };
      },
      async single() {
        const result = await builder.maybeSingle();
        return result.data ? result : { data: null, error: new Error("not found") };
      },
      then(resolve: (value: { data: Row[]; error: null }) => void) {
        const rows = tables[table] ?? [];
        const matches = rows.filter((row) => filters.every((filter) => filter(row)));
        if (operation === "update") matches.forEach((row) => Object.assign(row, payload));
        resolve({ data: matches, error: null });
      },
    };
    return builder;
  }

  return {
    tables,
    from(table: string) {
      if (!tables[table]) tables[table] = [];
      return {
        select: () => query(table, "select"),
        update: (patch: Row) => query(table, "update", patch),
        insert: (row: Row) => query(table, "insert", row),
      };
    },
  };
}

beforeEach(() => {
  workflow.run = { id: "run-1", current_step_key: "shooting" };
  workflow.stepRuns.clear();
  workflow.advances.length = 0;
  workflow.completedTasks.length = 0;
});

describe("shooting progress automation", () => {
  it("links one shooting calendar and workflow without completing the manual shooting check", async () => {
    const db = createDb({
      calendar_tasks: [{ id: "cal-1", date: "2026-09-11", title: "WINF 촬영", location: "WINF", category: "shooting" }],
      workflow_runs: [{ id: "run-1", shoot_date: "2026-09-11", client_name: "WINF", project_name: "9월 촬영", current_step_key: "shooting", status: "active" }],
      photo_storage_projects: [],
    });
    const { registerDetectedPhotoProject } = await import("@/lib/photo-storage/shootingProgress");
    const result = await registerDetectedPhotoProject(db as any, {
      folderName: "0911_WINF",
      detectedAt: "2026-09-11T10:00:00.000Z",
    });

    expect(result.link).toMatchObject({ calendarTaskId: "cal-1", workflowRunId: "run-1", matched: true });
    expect(db.tables.photo_storage_projects[0]).toMatchObject({
      source_relative_path: "0911_WINF",
      workflow_run_id: "run-1",
      calendar_task_id: "cal-1",
      status: "READY",
    });
    // 폴더 감지는 촬영 완료의 근거가 아니다. `shot`은 사용자가 직접 확인하므로 단계가 그대로다.
    expect(workflow.advances).toHaveLength(0);
    expect(db.tables.workflow_runs[0]).toMatchObject({ current_step_key: "shooting" });
  });

  it("stores detected photo counts and fills in an existing row", async () => {
    const db = createDb({ calendar_tasks: [], workflow_runs: [], photo_storage_projects: [] });
    const { registerDetectedPhotoProject, updateDetectedPhotoCounts } = await import("@/lib/photo-storage/shootingProgress");
    await registerDetectedPhotoProject(db as any, { folderName: "0911_WINF", rawCount: 10, jpgCount: 12, jpgBytes: 1200 });
    const row = db.tables.photo_storage_projects[0];
    expect(row).toMatchObject({ raw_count: 10, jpg_count: 12, jpg_bytes: 1200 });

    // 옛 감지기는 장수를 보내지 않는다. 이미 아는 값을 0으로 되돌리지 않는다.
    await registerDetectedPhotoProject(db as any, { folderName: "0911_WINF" });
    expect(row.jpg_count).toBe(12);
    // 장수만 바뀐 것은 폴더가 움직인 것이 아니다. 오래된 승인 대기가 최근 것으로 바뀌면 안 된다.
    row.updated_at = "2026-09-11T00:00:00.000Z";
    await registerDetectedPhotoProject(db as any, { folderName: "0911_WINF", jpgCount: 13 });
    expect(row).toMatchObject({ jpg_count: 13, updated_at: "2026-09-11T00:00:00.000Z" });
    expect(await updateDetectedPhotoCounts(db as any, "0911_WINF", { rawCount: 10, jpgCount: 15, jpgBytes: 1500 })).toBe(true);
    expect(row.jpg_count).toBe(15);

    // 정리가 시작된 뒤에는 작업 보고가 기준이다. 단, 한 번도 몰랐던 장수는 채운다.
    row.status = "MERGE_COMPLETED";
    expect(await updateDetectedPhotoCounts(db as any, "0911_WINF", { rawCount: 10, jpgCount: 30, jpgBytes: 3000 })).toBe(false);
    row.jpg_count = 0;
    expect(await updateDetectedPhotoCounts(db as any, "0911_WINF", { rawCount: 10, jpgCount: 15, jpgBytes: 1500 })).toBe(true);
    expect(await updateDetectedPhotoCounts(db as any, "unknown", { rawCount: 1, jpgCount: 1, jpgBytes: 1 })).toBe(false);
    expect(db.tables.photo_storage_projects).toHaveLength(1);
  });

  it("keeps an unmatched folder as a standalone photo project", async () => {
    const db = createDb({ calendar_tasks: [], workflow_runs: [], photo_storage_projects: [] });
    const { registerDetectedPhotoProject } = await import("@/lib/photo-storage/shootingProgress");
    const result = await registerDetectedPhotoProject(db as any, {
      folderName: "0911_WINF",
      detectedAt: "2026-09-11T10:00:00.000Z",
    });

    expect(result.link).toMatchObject({ workflowRunId: null, matched: false, reason: "calendar_not_found" });
    expect(db.tables.photo_storage_projects[0]).toMatchObject({ source_relative_path: "0911_WINF", status: "READY" });
    expect(workflow.advances).toHaveLength(0);
  });

  it("keeps a calendar-linked shooting as a standalone project when no workflow run exists", async () => {
    const db = createDb({
      calendar_tasks: [{ id: "cal-1", date: "2026-09-11", title: "WINF 촬영", location: "WINF", category: "shooting" }],
      workflow_runs: [],
      photo_storage_projects: [],
    });
    const { registerDetectedPhotoProject } = await import("@/lib/photo-storage/shootingProgress");
    const result = await registerDetectedPhotoProject(db as any, {
      folderName: "0911_WINF",
      detectedAt: "2026-09-11T10:00:00.000Z",
    });

    expect(result.link).toMatchObject({
      calendarTaskId: "cal-1",
      workflowRunId: null,
      matched: false,
      reason: "workflow_not_found",
    });
    expect(db.tables.photo_storage_projects[0]).toMatchObject({
      source_relative_path: "0911_WINF",
      calendar_task_id: "cal-1",
      workflow_run_id: null,
    });
    expect(workflow.advances).toHaveLength(0);
  });

  it("does not connect a folder to a same-date workflow for another customer", async () => {
    const db = createDb({
      calendar_tasks: [{ id: "cal-1", date: "2026-09-11", title: "WINF 촬영", location: "WINF", category: "shooting" }],
      workflow_runs: [
        { id: "run-winf", shoot_date: "2026-09-11", client_name: "WINF", project_name: "9월 촬영", status: "active" },
        { id: "run-other", shoot_date: "2026-09-11", client_name: "다른병원", project_name: "정기 촬영", status: "active" },
      ],
      photo_storage_projects: [],
    });
    const { registerDetectedPhotoProject } = await import("@/lib/photo-storage/shootingProgress");
    const result = await registerDetectedPhotoProject(db as any, {
      folderName: "0911_WINF",
      detectedAt: "2026-09-11T10:00:00.000Z",
    });

    expect(result.link.workflowRunId).toBe("run-winf");
  });

  it("does not connect to an old-year schedule when the nearest shoot date has none", async () => {
    const db = createDb({
      calendar_tasks: [{ id: "cal-old", date: "2025-09-11", title: "WINF 촬영", location: "WINF", category: "shooting" }],
      workflow_runs: [{ id: "run-old", shoot_date: "2025-09-11", client_name: "WINF", status: "active" }],
      photo_storage_projects: [],
    });
    const { registerDetectedPhotoProject } = await import("@/lib/photo-storage/shootingProgress");
    const result = await registerDetectedPhotoProject(db as any, {
      folderName: "0911_WINF",
      detectedAt: "2026-09-11T10:00:00.000Z",
    });

    expect(result.link).toMatchObject({ workflowRunId: null, calendarTaskId: null, reason: "calendar_not_found" });
  });

  it("records early classification while keeping the first unchecked payment item", async () => {
    workflow.run = { id: "run-1", current_step_key: "payment_confirm", client_id: "client-1", project_id: "proj-1" };
    const db = createDb({
      photo_storage_projects: [{ id: "project-1", workflow_run_id: "run-1" }],
      workflow_runs: [{ id: "run-1", current_step_key: "payment_confirm" }],
      olivia_events: [],
    });
    const { syncClassificationCompletedWorkflow } = await import("@/lib/photo-storage/shootingProgress");
    await syncClassificationCompletedWorkflow(db as any, "project-1");

    expect(workflow.advances).toHaveLength(0);
    expect(workflow.completedTasks).toHaveLength(0);
    expect(db.tables.workflow_runs[0]).toMatchObject({
      current_step_key: "payment_confirm",
      checks: { payment: { done: false }, backup_sorted: { done: true, by: "auto" } },
    });
  });

  it("records classification completion and waits for direct classification approval", async () => {
    workflow.run.current_step_key = "backup_sorting";
    const db = createDb({
      photo_storage_projects: [{ id: "project-1", workflow_run_id: "run-1" }],
      workflow_runs: [{ id: "run-1", current_step_key: "backup_sorting" }],
      workflow_step_runs: [],
    });
    const { syncClassificationCompletedWorkflow } = await import("@/lib/photo-storage/shootingProgress");
    await syncClassificationCompletedWorkflow(db as any, "project-1");

    expect(workflow.completedTasks).toHaveLength(0);
    expect(workflow.advances).toHaveLength(0);
    expect(db.tables.workflow_runs[0]).toMatchObject({
      current_step_key: "backup_sorting",
      checks: { backup_sorted: { done: true, by: "auto" }, sort_approved: { done: false } },
    });
  });

  it("moves selection to RAW approval and keeps completed matching there until manual approval", async () => {
    workflow.run.current_step_key = "client_selection";
    const db = createDb({
      photo_storage_projects: [{ id: "project-1", workflow_run_id: "run-1" }],
      select_galleries: [{ id: "gallery-1", photo_storage_project_id: "project-1", status: "selection_submitted" }],
      workflow_runs: [{ id: "run-1", current_step_key: "client_selection" }],
      workflow_step_runs: [],
    });
    const { syncSelectionSubmittedWorkflow, syncRawMatchWorkflow } = await import("@/lib/photo-storage/shootingProgress");

    await syncSelectionSubmittedWorkflow(db as any, "run-1");
    expect(db.tables.workflow_runs[0]).toMatchObject({ current_step_key: "raw_matching", checks: { client_selected: { done: true, by: "auto" } } });

    await syncRawMatchWorkflow(db as any, { projectId: "project-1", jobStatus: "COMPLETED" });
    expect(db.tables.select_galleries[0]).toMatchObject({ status: "raw_matched" });
    expect(workflow.advances).toHaveLength(0);
    expect(db.tables.workflow_runs[0]).toMatchObject({ current_step_key: "raw_matching", checks: { raw_approved: { done: false } } });
  });
});
