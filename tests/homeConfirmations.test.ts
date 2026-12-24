import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memorySupabase, type MemoryTables } from "./helpers/memorySupabase";

vi.mock("@/lib/assistant/owners/service", () => ({ ensurePrimaryAssistantOwner: async () => ({ id: "owner" }) }));
vi.mock("@/lib/assistant/conversations/service", () => ({
  getOrCreateAssistantConversation: async () => ({ id: "conversation" }),
  saveAssistantMessage: async (db: any, input: any) => { db.tables.olivia_chat_messages.push(input); return { message: input, duplicate: false }; },
}));

import { photoWorkState } from "@/lib/olivia/desktop/photoWorkTracking";
import { dismissHomeItem, withoutDismissed } from "@/lib/olivia/homeDismissals";
import { applyPhotoResultCheck, requestPhotoResultCheck } from "@/lib/olivia/photoResultCheck";
import { bridgeChoiceCardState } from "@/lib/photo-bridge/chatPhotoReply";
import { checkPhotoResults } from "@/lib/photo-classifier/node/photoResultCheck";
import { INTERNAL_REMOTE_JOB_ACTIONS, isInternalRemoteJob, PHOTO_CHECK_RESULTS_ACTION } from "@/lib/remote-jobs/internalActions";
import { countActiveRemoteWork } from "@/lib/remote-jobs/photoTaskQueue";
import { buildStatusPanelCollections } from "@/lib/system-status/panelService";

const db = (tables: MemoryTables) => memorySupabase(tables) as any;
const job = (id: string, status: string) => ({ id, status });

describe("상단 작업 배지", () => {
  it("지금 돌아가거나 실패한 원격 작업만 세고 승인 대기는 세지 않는다", () => {
    const approval = { id: "approval", kind: "photo_first_approval", remoteJob: null };
    expect(countActiveRemoteWork({ jobs: [], progress: [approval], dismissedIds: [] })).toBe(0);
    expect(countActiveRemoteWork({
      jobs: [job("a", "RUNNING"), job("b", "FAILED"), job("c", "QUEUED"), job("d", "COMPLETED"), job("e", "FAILED")],
      progress: [approval, { remoteJob: job("a", "RUNNING") }, { remoteJob: job("d", "RUNNING") }, { remoteJob: job("video", "RUNNING") }],
      dismissedIds: ["e"],
    })).toBe(3);
  });
});

describe("조회성 원격 작업", () => {
  const remote = (id: string, action: string, status: string, payload: Record<string, unknown> = {}) => ({
    id, action, status, payload, result: null, progress: {}, message: null, error: null, target_worker: "w",
    created_at: "2026-12-24T00:00:00Z", updated_at: "2026-12-24T00:00:00Z", completed_at: null,
  });

  it("폴더 조회와 RAW 미리 확인을 내부 작업으로 본다", () => {
    expect(INTERNAL_REMOTE_JOB_ACTIONS).toEqual(expect.arrayContaining(["LIST_FOLDER", "PHOTO_CHECK_RESULTS"]));
    expect(isInternalRemoteJob({ action: "PHOTO_BRIDGE_RAW_CHECKED", payload: { mode: "preview" } })).toBe(true);
    expect(isInternalRemoteJob({ action: "PHOTO_BRIDGE_RAW_CHECKED", payload: { mode: "copy" } })).toBe(false);
  });

  it("최근 활동과 진행 목록 어디에도 나오지 않는다", () => {
    const result = buildStatusPanelCollections({
      remoteJobs: [remote("list-done", "LIST_FOLDER", "COMPLETED"), remote("list-run", "LIST_FOLDER", "RUNNING"),
        remote("raw-open", "PHOTO_BRIDGE_RAW_CHECKED", "COMPLETED", { mode: "open" }),
        remote("real-done", "PHOTO_RESIZE", "COMPLETED"), remote("real-run", "PHOTO_PREPARE_SOURCE", "RUNNING")],
      diagnostics: { ok: true, checkedAt: "2026-12-24T01:00:00Z", issueCount: 0, summary: "정상", items: [] }, nowMs: Date.parse("2026-12-24T01:00:00Z"),
    });
    const ids = JSON.stringify([result.recentActivity, result.progress]);
    expect(ids).not.toMatch(/list-done|list-run|raw-open/);
    expect(ids).toContain("real-run");
  });
});

describe("진행을 누른 줄", () => {
  const running = (status: string, progress: unknown = null) => [{ id: "e", kind: "remote_job_progress", projectId: "p", remoteJob: { id: "j", status, message: null, error: null, progress } }] as any;

  it("같은 폴더 작업의 장수를 진행 막대로 보여준다", () => {
    expect(photoWorkState("JPG정리", { id: "p", status: "MERGING" }, running("RUNNING", { current: 513, total: 1130 })))
      .toEqual({ state: "running", text: "JPG정리 중 · 513 / 1,130장", percent: 45 });
    expect(photoWorkState("JPG정리", { id: "p", status: "MERGE_APPROVED" })).toEqual({ state: "running", text: "JPG정리 대기 중", percent: null });
  });

  it("폴더 단계가 넘어가야 완료, 실패하면 이유를 준다", () => {
    expect(photoWorkState("JPG정리", { id: "p", status: "MERGE_COMPLETED" })).toEqual({ state: "done" });
    expect(photoWorkState("분류", { id: "p", status: "MERGE_COMPLETED" }).state).toBe("running");
    expect(photoWorkState("분류", { id: "p", status: "CLASSIFY_COMPLETED" })).toEqual({ state: "done" });
    expect(photoWorkState("JPG정리", { id: "p", status: "MERGE_FAILED", merge_error: "같은 이름의 파일이 있습니다." })).toEqual({ state: "failed", reason: "같은 이름의 파일이 있습니다." });
  });
});

describe("안 했음·안 보냄", () => {
  it("닫은 항목만 빠지고 날짜를 옮긴 일정은 다시 나온다", async () => {
    const memory = db({ olivia_events: [] });
    await dismissHomeItem(memory, "schedule.not_done", { id: "t", date: "2026-12-23" });
    const tasks = [{ id: "t", date: "2026-12-23" }, { id: "t", date: "2026-12-24" }, { id: "other", date: "2026-12-23" }];
    expect(await withoutDismissed(memory, "schedule.not_done", tasks)).toEqual(tasks.slice(1));
    expect(await withoutDismissed(memory, "mailing.not_sending", [{ id: "t" }])).toEqual([{ id: "t" }]);
  });
});

describe("이미 정리된 폴더 확인", () => {
  let root = "";
  const roots = () => ({ sourceRoot: path.join(root, "source"), workRoot: path.join(root, "work") });
  const file = async (...parts: string[]) => { const target = path.join(root, ...parts); await mkdir(path.dirname(target), { recursive: true }); await writeFile(target, "x"); };
  const project = (id: string, status = "READY") => ({ id, status, source_relative_path: id, updated_at: "2026-12-24T00:00:00Z" });

  beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), "photo-results-")); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it("JPG전체에 사진이 있고 남은 JPG가 없을 때만 끝난 것으로 본다", async () => {
    await file("source", "done", "JPG전체", "A.JPG"); await file("source", "done", "A.CR3");
    await file("source", "partial", "JPG전체", "A.JPG"); await file("source", "partial", "card2", "B.JPG");
    await mkdir(path.join(root, "source", "empty", "JPG전체"), { recursive: true });
    await file("source", "raw-only", "A.CR3");
    await file("source", "linked", "A.CR3"); await symlink(path.join(root, "source", "done", "JPG전체"), path.join(root, "source", "linked", "JPG전체"));
    const result = await checkPhotoResults(["done", "partial", "empty", "raw-only", "linked", "missing", "../source/done"].map((id) => project(id)), roots());
    expect(result.doneProjectIds).toEqual(["done"]);
  });

  it("분류는 씬별분류에 JPG전체만큼 들어 있을 때만 끝난 것으로 본다", async () => {
    for (const id of ["done", "half", "none"]) { await file("source", id, "JPG전체", "A.JPG"); await file("source", id, "JPG전체", "B.JPG"); }
    await file("work", "done", "씬별분류", "01", "A.JPG"); await file("work", "done", "씬별분류", "02", "B.JPG");
    await file("work", "half", "씬별분류", "01", "A.JPG");
    const result = await checkPhotoResults(["done", "half", "none"].map((id) => project(id, "MERGE_COMPLETED")), roots());
    expect(result.doneProjectIds).toEqual(["done"]);
  });

  it("그대로인 폴더만 알림에서 빼고 채팅에 한 줄로 알린다", async () => {
    const row = (id: string, patch = {}) => ({ ...project(id), project_name: `${id}_폴더`, notification_dismissed_at: null, notification_deferred_until: null, ...patch });
    const memory = db({ olivia_chat_messages: [], photo_storage_events: [], photo_storage_projects: [row("1"), row("2"), row("3", { status: "MERGING" }), row("4", { updated_at: "2026-12-24T05:00:00Z" })] });
    const asked = { id: "job", payload: { projects: ["1", "2", "3", "4", "5"].map((id) => project(id)) } };
    expect(await applyPhotoResultCheck(memory, asked, { doneProjectIds: ["1", "2", "3", "4"] })).toBe(2);
    expect(memory.tables.photo_storage_projects.map((item: any) => [item.status, Boolean(item.notification_dismissed_at)])).toEqual([["READY", true], ["READY", true], ["MERGING", false], ["READY", false]]);
    expect(memory.tables.olivia_chat_messages.map((item: any) => item.content)).toEqual(["1_폴더 외 1건은 이미 JPG정리돼 있어서 확인 목록에서 뺐어요."]);
    expect(await applyPhotoResultCheck(memory, asked, undefined)).toBe(0);
  });

  it("워커가 켜져 있을 때만, 4시간에 한 번만 묻는다", async () => {
    vi.stubEnv("OLIVIA_WORKER_ID", "w");
    const now = Date.now();
    const worker = (patch = {}) => ({ worker_id: "w", last_seen_at: new Date(now).toISOString(), nas_connected: true, ...patch });
    const memory = (workerRow: Record<string, unknown>, jobs: Record<string, unknown>[] = []) => db({ remote_workers: [workerRow], remote_jobs: jobs, photo_storage_projects: [{ ...project("1"), notification_dismissed_at: null }] });
    expect(await requestPhotoResultCheck(memory(worker({ last_seen_at: "2020-01-01T00:00:00Z" })), now)).toBe(false);
    expect(await requestPhotoResultCheck(memory(worker({ nas_connected: null })), now)).toBe(false);
    const asked = (hours: number) => [{ action: PHOTO_CHECK_RESULTS_ACTION, created_at: new Date(now - hours * 3_600_000).toISOString() }];
    expect(await requestPhotoResultCheck(memory(worker(), asked(1)), now)).toBe(false);
    const ready = memory(worker(), asked(5));
    expect(await requestPhotoResultCheck(ready, now)).toBe(true);
    expect(ready.tables.remote_jobs.at(-1)).toMatchObject({ action: PHOTO_CHECK_RESULTS_ACTION, target_worker: "w", payload: { projects: [{ id: "1" }] } });
    vi.unstubAllEnvs();
  });
});

describe("채팅 확인 카드", () => {
  const value = (id: string, choice: number) => `사진 작업 선택 ${id.repeat(36)} ${choice}`;
  const choices = [{ label: "이 조건으로 진행", value: value("a", 1) }, { label: "취소", value: value("a", 0) }];
  const user = (text: string) => ({ role: "user", blocks: [{ type: "text" as const, text }] });
  const card = { role: "assistant", blocks: [{ type: "bridge_photo_choices" as const, choices: [{ label: "취소", value: value("b", 0) }] }] };

  it("답한 뒤에는 결과만 남고, 새 카드가 나오면 닫힌다", () => {
    expect(bridgeChoiceCardState(choices, [])).toBe("pending");
    expect(bridgeChoiceCardState(choices, [user(value("a", 1)), card])).toBe("진행함");
    expect(bridgeChoiceCardState(choices, [user(value("a", 0))])).toBe("취소함");
    expect(bridgeChoiceCardState(choices, [user("응")])).toBe("진행함");
    expect(bridgeChoiceCardState(choices, [user("취소")])).toBe("취소함");
    expect(bridgeChoiceCardState(choices, [user("다른 폴더로 해줘"), card])).toBe("새 질문으로 바뀜");
    expect(bridgeChoiceCardState(choices, [user("오늘 일정 알려줘")])).toBe("pending");
  });
});
