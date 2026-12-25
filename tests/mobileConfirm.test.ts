import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  nasTone: "ok",
  approve: vi.fn(async () => ({})), retry: vi.fn(async () => ({})), complete: vi.fn(async () => ({})), defer: vi.fn(async () => ({})),
  setTaskCompleted: vi.fn(async () => true), refresh: vi.fn(async () => undefined),
  panel: null as any, dashboard: null as any,
}));
vi.mock("@/components/dashboard/HomeDashboardData", () => ({ useHomeDashboardData: () => ({ data: state.dashboard, state: "ready", refresh: state.refresh, setTaskCompleted: state.setTaskCompleted, savingTaskIds: new Set() }) }));
vi.mock("@/components/olivia-os/OliviaRuntimeStatusProvider", () => ({ useOliviaRuntimeStatus: () => ({ data: state.panel, initialized: true, refresh: state.refresh }) }));
vi.mock("@/components/photo-storage/PhotoProjectNotificationProvider", () => ({ usePhotoProjectNotifications: () => ({ projects: [], approve: state.approve, retry: state.retry, complete: state.complete, defer: state.defer, refresh: state.refresh }) }));
vi.mock("@/lib/remote-jobs/useSharedPhotoWorkerStatus", () => ({ useSharedPhotoWorkerStatus: () => ({ workers: [{ online: true, workerStatus: "idle" }], state: "connected", nasTone: state.nasTone }) }));
// 서버 렌더는 처음 값만 읽으므로, 지금 저장된 값을 읽게 한다.
vi.mock("zustand", async (original) => {
  const actual = await original<typeof import("zustand")>();
  return { ...actual, create: (setup: any) => { const store = actual.createStore(setup); return Object.assign((select: any = (value: any) => value) => select(store.getState()), store); } };
});
vi.mock("@/lib/olivia/homeAskClient", () => ({ checkHomeAsksNow: async () => undefined }));

import { useUndoStore } from "@/components/olivia-mobile/MobileUndo";
import { useMobileConfirm, type MobileConfirm } from "@/components/olivia-mobile/useMobileConfirm";
import { HOLD_MS } from "@/lib/olivia/mobile/heldActions";
import { NAS_BLOCKED_TEXT } from "@/lib/olivia/mobile/photoTasks";

const TASK = { id: "task-1", title: "서울온안과 촬영", date: "2026-12-24", time: "09:00", completed: false } as any;
const PHOTO = { id: "photo:p1", kind: "photo_approval", projectId: "p1", title: "1223_나우다", detail: "", level: "warning", createdAt: "2026-12-24T00:00:00Z", href: "/", actions: [] } as any;
const APPROVAL = { id: "approval:a1", kind: "approval", title: "견적서 승인", detail: "", createdAt: "2026-12-24T00:00:00Z", href: "/", actions: [] } as any;
const calls = () => vi.mocked(fetch).mock.calls.map(([url, init]) => [init?.method, String(url), init?.body ? JSON.parse(String(init.body)) : undefined]);
const undo = async () => { await useUndoStore.getState().notice!.undo!(); };

function read(): MobileConfirm {
  let value!: MobileConfirm;
  function Probe() { value = useMobileConfirm(); return null; }
  renderToStaticMarkup(createElement(Probe));
  return value;
}

beforeEach(() => {
  state.nasTone = "ok";
  state.panel = { myTurn: [], progress: [], panelIssues: [], recentActivity: [] };
  state.dashboard = { todayTasks: [], overdueTasks: [TASK], mailing: { pending: [{ id: "mail-1", hospital_name: "글로리의원", status: "ready", created_at: "2026-12-24T00:00:00Z" }] } };
  vi.stubGlobal("window", Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
  vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true })));
  useUndoStore.setState({ notice: null });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("모바일 확인 시트", () => {
  it("[끝남]은 PC와 같은 완료 저장을 쓰고, 되돌리면 완료를 푼다", async () => {
    await read().finishTask(TASK, true);
    expect(state.setTaskCompleted).toHaveBeenCalledWith("task-1", true);
    await undo();
    expect(calls()).toEqual([["POST", "/api/calendar/complete", { id: "task-1", completed: false }]]);
  });

  it("[안 했음]은 완료로 바꾸지 않고 정리하며 되돌릴 수 있다", async () => {
    await read().finishTask(TASK, false);
    await undo();
    expect(state.setTaskCompleted).not.toHaveBeenCalled();
    expect(calls()).toEqual([["POST", "/api/calendar/not-done", { id: "task-1" }], ["DELETE", "/api/calendar/not-done", { id: "task-1" }]]);
  });

  it("[이미 했음]·[3일 뒤]는 PC와 같은 동작이고 확인 목록으로 되돌린다", async () => {
    await read().finishPhoto(PHOTO, true);
    expect(state.complete).toHaveBeenCalledWith("p1");
    await undo();
    await read().finishPhoto(PHOTO, false);
    expect(state.defer).toHaveBeenCalledWith("p1");
    await undo();
    expect(calls()).toEqual([["POST", "/api/photo-storage/projects/p1/restore", undefined], ["POST", "/api/photo-storage/projects/p1/restore", undefined]]);
  });

  it("메일 [안 보냄]도 되돌릴 수 있다", async () => {
    await read().skipMail(state.dashboard.mailing.pending[0]);
    await undo();
    expect(calls().map(([method, url]) => [method, url])).toEqual([["POST", "/api/mailing/mail-1/not-sending"], ["DELETE", "/api/mailing/mail-1/not-sending"]]);
  });

  it("승인은 5초 안에 되돌리면 아예 보내지 않고, 지나면 한 번만 보낸다", async () => {
    vi.useFakeTimers();
    const first = read().decide(APPROVAL, "/api/agent/approvals/a1/approve", true);
    await undo();
    await first;
    await vi.advanceTimersByTimeAsync(HOLD_MS * 2);
    expect(fetch).not.toHaveBeenCalled();

    const second = read().decide(APPROVAL, "/api/agent/approvals/a1/approve", true);
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    await second;
    expect(calls()).toEqual([["POST", "/api/agent/approvals/a1/approve", undefined]]);
    expect(useUndoStore.getState().notice?.text).toBe("견적서 승인 — 승인했어요");
    expect(useUndoStore.getState().notice?.undo).toBeUndefined();
  });

  it("승인을 기다리는 동안 앱을 떠나면 바로 저장한다", async () => {
    vi.useFakeTimers();
    const { flushHeldActions } = await import("@/lib/olivia/mobile/heldActions");
    const pending = read().decide(APPROVAL, "/api/agent/approvals/a1/reject", false);
    flushHeldActions();
    await pending;
    expect(calls()).toEqual([["POST", "/api/agent/approvals/a1/reject", undefined]]);
  });

  it("NAS가 끊겨 있으면 [진행]을 시작하지 않고 바로 이유를 보여준다", async () => {
    state.nasTone = "error";
    read().startPhoto(PHOTO, 0, "JPG정리");
    expect(state.approve).not.toHaveBeenCalled();
    expect(Object.values(read().rows.errors)).toContain(NAS_BLOCKED_TEXT);
    state.nasTone = "ok";
    read().startPhoto(PHOTO, 0, "JPG정리");
    expect(state.approve).toHaveBeenCalledWith("p1");
  });
});
