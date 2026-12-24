import { describe, expect, it, vi } from "vitest";
import { memorySupabase } from "./helpers/memorySupabase";

vi.mock("@/lib/assistant/conversations/service", () => ({
  saveAssistantMessage: async (db: any, input: any) => {
    const rows = db.tables.olivia_chat_messages as any[];
    if (rows.some((row) => row.external_message_id === input.externalMessageId)) return { message: {}, duplicate: true };
    rows.push({ id: `result-${rows.length}`, owner_id: input.ownerId, conversation_id: input.conversationId, content: input.content,
      external_message_id: input.externalMessageId, metadata: input.metadata, created_at: new Date().toISOString() });
    return { message: rows.at(-1), duplicate: false };
  },
}));

import { operationJobOutcome, reconcilePhotoJobResults, recordPhotoJobResult } from "@/lib/olivia/photoJobResults";
import { trackedPhotoJobs, verifiedWorkFromMetadata, verifiedWorkFromTool } from "@/lib/olivia/v2/verifiedWork";
import { photoStartSummary } from "@/lib/photo-storage/startSummary";

function createDb(project: Record<string, unknown>, jobs: Record<string, unknown>[] = []) {
  return memorySupabase({
    photo_storage_projects: [{ id: "p1", project_name: "1224_서울온안과", ...project }],
    remote_jobs: jobs,
    olivia_chat_messages: [{
      id: "start", owner_id: "owner", conversation_id: "chat", external_message_id: "reply", created_at: new Date().toISOString(),
      metadata: { trackedPhotoJobs: [{ id: "p1", task: "jpg-prep", label: "JPG 정리" }, ...jobs.map(({ id }) => ({ id, task: "operation", label: "RAW 매칭" }))] },
    }],
  }) as any;
}
const last = (db: any) => db.tables.olivia_chat_messages.at(-1);

describe("작업 결과를 같은 채팅에 남긴다", () => {
  it("끝나면 실제 장수를 한 번만 남긴다", async () => {
    const db = createDb({ status: "MERGE_COMPLETED", merged_jpg_count: 342 });
    expect(await recordPhotoJobResult(db, "p1")).toBe(true);
    expect(last(db)).toMatchObject({ conversation_id: "chat", content: "1224_서울온안과: JPG 342장 정리 완료" });
    expect(await recordPhotoJobResult(db, "p1")).toBe(false);
    expect(await reconcilePhotoJobResults(db, "owner")).toBe(0);
  });

  it("실패하면 이유를 남기고, 진행 중이면 아무 말도 하지 않는다", async () => {
    const running = createDb({ status: "MERGING" });
    expect(await recordPhotoJobResult(running, "p1")).toBe(false);
    const failed = createDb({ status: "MERGE_FAILED", merge_error: "NAS 연결이 끊겼습니다.", merge_job_id: "j1" });
    expect(await reconcilePhotoJobResults(failed, "owner")).toBe(1);
    expect(last(failed).content).toContain("끝내지 못했어요. NAS 연결이 끊겼습니다.");
  });

  it("채팅에서 시작하지 않은 작업은 건드리지 않는다", async () => {
    expect(await recordPhotoJobResult(createDb({ status: "MERGE_COMPLETED" }), "other")).toBe(false);
  });

  it("RAW 매칭은 작업 결과의 장수를 말한다", async () => {
    const db = createDb({ status: "MERGING" }, [{ id: "raw-1", status: "COMPLETED", payload: { project_relative_path: "2026/1224_서울온안과" },
      result: { ok: true, selectedCount: 30, matchedCount: 28, missingNames: ["a", "b"] } }]);
    expect(await recordPhotoJobResult(db, "raw-1")).toBe(true);
    expect(last(db).content).toBe("1224_서울온안과: RAW 매칭 완료. 선택 30장 중 RAW 28장을 맞췄어요. 못 찾은 RAW 2장");
  });

  it("완료로 보고됐어도 결과가 실패면 실패로 말한다", () => {
    expect(operationJobOutcome({ status: "COMPLETED", result: { ok: false, error: "셀렉이 없습니다." } })).toEqual({ state: "error", text: "셀렉이 없습니다." });
    expect(operationJobOutcome({ status: "RUNNING" })).toBeNull();
  });
});

describe("시작했다는 말은 실제 작업이 있을 때만 한다", () => {
  it("저장된 상태로 시작·진행 중·완료를 구분하고 작업 id를 담는다", () => {
    expect(photoStartSummary("jpg-prep", { id: "p1", status: "MERGE_APPROVED" })).toMatchObject({ started: true, text: "JPG 정리를 시작했어요. (작업 id p1)" });
    expect(photoStartSummary("jpg-prep", { id: "p1", status: "MERGING" }).text).not.toContain("시작했어요");
    expect(photoStartSummary("jpg-prep", { id: "p1", status: "COPY_COMPLETED" })).toMatchObject({ started: false, finished: true });
    expect(photoStartSummary("classification", { id: "p1", status: "CLASSIFY_COMPLETED" })).toMatchObject({ started: false, finished: true });
  });

  it("저장이 확인된 작업만 추적하고, 이미 끝난 작업은 추적하지 않는다", () => {
    const tool = (data: Record<string, unknown>, persisted = true) => verifiedWorkFromTool({
      tool: "start_photo_source_prep", success: true, data: { summary: "시작", projectId: "p1", ...data },
      verification: { executed: true, persisted } as any,
    });
    const work = tool({});
    expect(work && trackedPhotoJobs(verifiedWorkFromMetadata([work]))).toEqual([{ id: "p1", task: "jpg-prep", label: "JPG 정리" }]);
    expect(trackedPhotoJobs([tool({ alreadyFinished: true })!])).toEqual([]);
    expect(tool({}, false)).toBeUndefined();
  });
});
