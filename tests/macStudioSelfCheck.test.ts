import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { memorySupabase, type MemoryTables } from "./helpers/memorySupabase";

const state = vi.hoisted(() => ({ db: null as any, reconnect: { phase: "idle", text: "" } }));
vi.mock("@/lib/passkey", () => ({ isAdminSession: () => true }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => state.db }));
vi.mock("@/lib/remoteWorkerAuth", () => ({ authorizeWorker: () => "studio", getConfiguredWorkerId: () => "studio" }));
vi.mock("@/lib/assistant/owners/service", () => ({ ensurePrimaryAssistantOwner: async () => ({ id: "owner" }) }));
vi.mock("@/lib/assistant/conversations/service", () => ({
  getOrCreateAssistantConversation: async () => ({ id: "conversation" }),
  saveAssistantMessage: async (db: any, input: any) => {
    const known = db.tables.messages.some(({ externalMessageId }: any) => externalMessageId === input.externalMessageId);
    if (!known) db.tables.messages.push(input);
    return { message: input, duplicate: known };
  },
}));
vi.mock("@/lib/remote-jobs/useMacStudioCheck", () => ({ useMacStudioCheck: () => ({ check: { phase: "idle", text: "" }, reconnect: state.reconnect, recheck: vi.fn(), reconnectNas: vi.fn() }) }));

import { POST as saveCheck } from "@/app/api/worker/self-check/route";
import { POST as askCheck } from "@/app/api/system-status/self-check/route";
import { DELETE as restoreAlert, POST as closeAlert } from "@/app/api/system-status/nas-alert/route";
import MobileSelfCheck from "@/components/olivia-mobile/MobileSelfCheck";
import { StatusPanelSelfCheck } from "@/components/olivia-os/StatusPanelSelfCheck";
import { isConfirmationEntry } from "@/lib/olivia/desktop/homeSections";
import { withoutDismissed } from "@/lib/olivia/homeDismissals";
import { reportNasReconnectToChat, requestNasReconnectFromChat } from "@/lib/olivia/nasRecovery";
import type { WorkerSelfCheck } from "@/lib/remote-jobs/selfCheck";
import { isNasReconnectChatRequest } from "@/lib/system-status/chatIntent";
import { formatSystemStatusForChat } from "@/lib/system-status/format";
import { normalizeStatusPanelData } from "@/lib/system-status/panelModel";
import { buildStatusPanelCollections } from "@/lib/system-status/panelService";
import { buildSelfCheckReport, type SelfCheckItemId, type SelfCheckReport } from "@/lib/system-status/selfCheckReport";

const OUTAGE = "2026-12-25T00:00:00.000Z";
const TB = 1e12;
const snapshot = (nas: Partial<WorkerSelfCheck["nas"]> = {}, over: Partial<WorkerSelfCheck> = {}): WorkerSelfCheck => ({
  version: 1, checkedAt: new Date().toISOString(), hermes: { ok: true },
  nas: { connected: true, reconnecting: false, disconnectedAt: null, failures: 0, lastAttemptAt: null, nextAttemptAt: null, reason: null, recoveredOutage: null, ...nas },
  disks: [{ id: "workstation", mounted: true, freeBytes: 2 * TB, totalBytes: 4 * TB }, { id: "agentstation", mounted: true, freeBytes: 0.3 * TB, totalBytes: 4 * TB }],
  ...over,
});
const lost = (failures: number) => snapshot({ connected: false, disconnectedAt: OUTAGE, failures });
const report = (check: WorkerSelfCheck | null, options: { tunnel?: boolean; seenAt?: string } = {}) => buildSelfCheckReport({
  worker: { last_seen_at: options.seenAt ?? new Date().toISOString(), nas_connected: check?.nas.connected ?? null, self_check: check },
  tunnel: { checked: true, online: options.tunnel ?? true },
});
const item = (value: SelfCheckReport, id: SelfCheckItemId) => value.items.find((entry) => entry.id === id)!;
const post = (url: string, body?: unknown, method = "POST") => new NextRequest(`http://localhost${url}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
const use = (tables: MemoryTables) => { state.db = memorySupabase({ messages: [], remote_jobs: [], remote_workers: [], olivia_events: [], ...tables }); return state.db.tables as MemoryTables; };
const worker = (over: Record<string, unknown> = {}) => ({ worker_id: "studio", last_seen_at: new Date().toISOString(), nas_connected: false, self_check: lost(1), ...over });

beforeEach(() => { state.reconnect = { phase: "idle", text: "" }; });

describe("점검 결과", () => {
  it("문제가 있는 항목에만 이유와 할 일을 적고, 남은 용량이 10% 미만이면 경고한다", () => {
    const value = report(snapshot());
    expect(value.items.map(({ id, level }) => [id, level])).toEqual([
      ["worker", "ok"], ["nas", "ok"], ["hermes", "ok"], ["tunnel", "ok"], ["workstation", "ok"], ["agentstation", "warning"],
    ]);
    expect(item(value, "agentstation")).toMatchObject({ state: "300GB 남음 · 전체 4.0TB", reason: expect.any(String), todo: expect.any(String) });
    expect(item(value, "workstation").reason).toBeUndefined();
  });

  it("워커가 꺼져 있으면 옛 결과로 정상이라고 하지 않는다", () => {
    const value = report(snapshot(), { seenAt: "2026-12-01T00:00:00Z", tunnel: false });
    expect(item(value, "worker").level).toBe("error");
    expect(["nas", "hermes", "tunnel", "workstation"].map((id) => item(value, id as SelfCheckItemId).level)).toEqual(Array(4).fill("unknown"));
  });

  it("점검이 멈춘 지 오래면 디스크를 확인 안 됨으로 둔다", () => {
    expect(item(report(snapshot({}, { checkedAt: new Date(Date.now() - 20 * 60_000).toISOString() })), "workstation").level).toBe("unknown");
  });

  it("헤르메스는 도는데 밖에서 닿지 않으면 터널만 문제라고 한다", () => {
    const value = report(snapshot(), { tunnel: false });
    expect([item(value, "hermes").level, item(value, "tunnel").level]).toEqual(["ok", "error"]);
  });

  it("다시 연결하는 동안에는 'NAS 다시 연결 중'이고, 멈춘 시도를 계속 믿지 않는다", () => {
    const trying = { ...lost(1), nas: { ...lost(1).nas, reconnecting: true } };
    expect(item(report(trying), "nas").state).toBe("NAS 다시 연결 중");
    expect(item(report({ ...trying, checkedAt: new Date(Date.now() - 3 * 60_000).toISOString() }), "nas").state).toBe("연결 안 됨");
  });

  it("PC, 모바일, 채팅이 같은 값을 보여준다", () => {
    const saved = report(lost(1), { tunnel: false });
    // 화면이 서버에서 받아 읽는 과정까지 거친다.
    const diagnostics = { ok: true as const, checkedAt: OUTAGE, issueCount: 0, summary: "", items: [], selfCheck: saved };
    const received = normalizeStatusPanelData(JSON.parse(JSON.stringify({ diagnostics }))).diagnostics.selfCheck!;
    expect(received).toEqual(JSON.parse(JSON.stringify(saved)));
    const pc = renderToStaticMarkup(createElement(StatusPanelSelfCheck, { report: received }));
    const mobile = renderToStaticMarkup(createElement(MobileSelfCheck, { report: received }));
    const chat = formatSystemStatusForChat(diagnostics);
    for (const { label, state: text, reason } of received.items) {
      for (const shown of [pc, mobile, chat]) { expect(shown).toContain(label); expect(shown).toContain(text); if (reason) expect(shown).toContain(reason); }
    }
    for (const shown of [pc, mobile]) {
      expect(shown.match(/data-tone="bad"/g)?.length).toBeGreaterThan(0);
      expect(shown).toContain(">다시 연결</button>");
      expect(shown).toContain(">다시 확인</button>");
    }
  });

  it("PC 홈에서도 작업 메뉴 안에서 상태 패널을 열 수 있다", () => {
    expect(readFileSync("components/olivia-os/OliviaDesktop.module.css", "utf8"))
      .toMatch(/\.topBar\[data-home="true"\] \.headerTaskPopover \.statusPanelTrigger \{ display: inline-flex/);
  });

  it("NAS가 붙어 있으면 [다시 연결]을 보여주지 않고, 누른 결과는 그 줄에 보인다", () => {
    expect(renderToStaticMarkup(createElement(StatusPanelSelfCheck, { report: report(snapshot()) }))).not.toContain(">다시 연결</button>");
    state.reconnect = { phase: "failed", text: "키체인을 확인해 주세요" };
    for (const view of [StatusPanelSelfCheck, MobileSelfCheck]) expect(renderToStaticMarkup(createElement(view, { report: report(lost(1)) }))).toContain("키체인을 확인해 주세요");
  });
});

describe("NAS 알림", () => {
  const myTurn = (check: WorkerSelfCheck, dismissed = false) => buildStatusPanelCollections({
    diagnostics: { ok: true, checkedAt: OUTAGE, issueCount: 0, summary: "", items: [], selfCheck: report(check) }, nasAskDismissed: dismissed,
  }).myTurn;

  it("세 번 연달아 실패했을 때부터 대표님 확인에 한 건만 띄운다", () => {
    expect(myTurn(lost(2))).toEqual([]);
    const [third, fifth] = [myTurn(lost(3)), myTurn(lost(5))];
    expect(third).toHaveLength(1);
    expect(isConfirmationEntry(third[0])).toBe(true);
    expect(third[0]).toMatchObject({ title: "NAS에 자동으로 다시 연결하지 못했어요", detail: "맥스튜디오 Finder에서 연결해 주세요", createdAt: OUTAGE });
    expect(third[0].actions?.map(({ label }) => label)).toEqual(["다시 시도", "닫기"]);
    expect(fifth.map(({ id }) => id)).toEqual(third.map(({ id }) => id));
    expect(myTurn(snapshot())).toEqual([]);
  });

  it("[닫기]를 누르면 같은 끊김으로는 다시 묻지 않고, 새 끊김에는 다시 묻는다", async () => {
    use({});
    const url = `/api/system-status/nas-alert?outage=${encodeURIComponent(OUTAGE)}`;
    const left = async (id: string) => (await withoutDismissed(state.db, "nas.reconnect_failed", [{ id }])).length;
    expect((await closeAlert(post(url))).status).toBe(200);
    expect(await left(OUTAGE)).toBe(0);
    expect(await left("2026-12-26T00:00:00.000Z")).toBe(1);
    expect(myTurn(lost(4), true)).toEqual([]);
    expect((await restoreAlert(post(url, undefined, "DELETE"))).status).toBe(200);
    expect(await left(OUTAGE)).toBe(1);
  });
});

describe("워커가 보낸 결과 저장", () => {
  it("다시 연결되면 채팅에 한 줄만 남기고, 폴링 시각은 바꾸지 않는다", async () => {
    const tables = use({ remote_workers: [worker({ last_seen_at: OUTAGE })] });
    const recovered = snapshot({ recoveredOutage: OUTAGE });
    for (let count = 0; count < 3; count += 1) expect((await saveCheck(post("/api/worker/self-check", recovered))).status).toBe(200);
    expect(tables.messages.map(({ content }) => content)).toEqual(["✓ NAS가 다시 연결됐어요"]);
    expect(tables.remote_workers[0]).toMatchObject({ nas_connected: true, last_seen_at: OUTAGE, self_check: { nas: { connected: true } } });
  });

  it("모르는 모양의 결과는 저장하지 않는다", async () => {
    const tables = use({ remote_workers: [worker()] });
    expect((await saveCheck(post("/api/worker/self-check", { version: 9 }))).status).toBe(400);
    expect(tables.remote_workers[0].nas_connected).toBe(false);
  });
});

describe("[다시 연결]과 [다시 확인]", () => {
  const ask = async (action: string) => { const response = await askCheck(post("/api/system-status/self-check", { action })); return { status: response.status, body: await response.json() }; };

  it("워커에 한 번만 맡기고, 두 번 눌러도 같은 작업을 기다린다", async () => {
    const tables = use({ remote_workers: [worker()] });
    const first = await ask("reconnect");
    expect(tables.remote_jobs).toEqual([expect.objectContaining({ action: "NAS_RECONNECT", target_worker: "studio", status: "QUEUED" })]);
    expect((await ask("reconnect")).body.jobId).toBe(first.body.jobId);
    await ask("check");
    expect(tables.remote_jobs.map(({ action }) => action)).toEqual(["NAS_RECONNECT", "SELF_CHECK"]);
  });

  it("맡길 수 없으면 작업을 만들지 않고 이유를 말한다", async () => {
    let tables = use({ remote_workers: [worker({ last_seen_at: OUTAGE.replace("2026", "2025") })] });
    expect(await ask("reconnect")).toMatchObject({ status: 409, body: { error: expect.stringContaining("응답하지 않아요") } });
    tables = use({ remote_workers: [worker({ self_check: null })] });
    expect(await ask("check")).toMatchObject({ status: 409, body: { error: expect.stringContaining("업데이트") } });
    expect(tables.remote_jobs).toEqual([]);
  });

  it("채팅으로도 같은 작업을 맡기고, 실패하면 이유를 채팅에 남긴다", async () => {
    for (const text of ["NAS 다시 연결해줘", "나스 재연결 해줘", "nas 연결해줘"]) expect(isNasReconnectChatRequest(text)).toBe(true);
    for (const text of ["NAS 다시 연결됐어?", "NAS 왜 연결이 안돼", "NAS 연결 상태 확인해줘", "고객 연결해줘"]) expect(isNasReconnectChatRequest(text)).toBe(false);
    const tables = use({ remote_workers: [worker()] });
    expect(await requestNasReconnectFromChat(state.db)).toContain("결과는 여기에 남길게요");
    const [job] = tables.remote_jobs;
    await reportNasReconnectToChat(state.db, { id: job.id, payload: job.payload }, { result: { connected: false, reason: "키체인을 확인해 주세요." } });
    await reportNasReconnectToChat(state.db, { id: "button", payload: {} }, { result: { connected: false } });
    expect(tables.messages.map(({ content }) => content)).toEqual(["NAS에 다시 연결하지 못했어요. 키체인을 확인해 주세요."]);
  });
});
