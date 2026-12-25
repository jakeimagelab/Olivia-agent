import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkNas, NAS_URL_MISSING, readNasUrl, type NasDeps } from "@/lib/remote-jobs/node/nasReconnect";
import { reconnectNasNow, runSelfCheck, type SelfCheckDeps } from "@/lib/remote-jobs/node/selfCheck";
import type { WorkerNasCheck, WorkerSelfCheck } from "@/lib/remote-jobs/selfCheck";
import { createRunnerInvocation } from "@/lib/remote-jobs/node/workerRunnerInvocation";
import { INTERNAL_REMOTE_JOB_ACTIONS, isInternalRemoteJob, NAS_RECONNECT_ACTION, SELF_CHECK_ACTION } from "@/lib/remote-jobs/internalActions";

const START = Date.parse("2026-12-25T00:00:00Z");
const URL_ENV = { OLIVIA_NAS_SMB_URL: "smb://192.168.0.10/BackUp(RAID)" };
const minutes = (value: number) => value * 60_000;

/** 시계와 NAS를 흉내 낸다. mountWorks가 true면 연결을 시도했을 때 붙는다. */
function nas(options: { connected?: boolean; mountWorks?: boolean; env?: Record<string, string> } = {}) {
  const state = { now: START, connected: options.connected ?? false, mountWorks: options.mountWorks ?? false, attempts: [] as number[] };
  const deps: NasDeps = {
    now: () => state.now, isConnected: async () => state.connected, env: options.env ?? URL_ENV,
    mount: async () => { state.attempts.push((state.now - START) / 60_000); if (state.mountWorks) state.connected = true; return state.mountWorks; },
  };
  return { state, deps };
}

describe("NAS 자동 재연결", () => {
  it("끊긴 것을 보면 바로 시도하고, 실패하면 1분, 5분, 15분, 이후 15분마다 다시 한다", async () => {
    const { state, deps } = nas();
    let check: WorkerNasCheck | null = null;
    for (let minute = 0; minute <= 52; minute += 1) {
      state.now = START + minutes(minute);
      check = await checkNas(check, {}, deps);
    }
    expect(state.attempts).toEqual([0, 1, 6, 21, 36, 51]);
    expect(check).toMatchObject({ connected: false, failures: 6, disconnectedAt: new Date(START).toISOString() });
  });

  it("시도하는 동안 '다시 연결 중'을 알리고, 붙으면 연결됨과 다시 붙은 끊김을 알린다", async () => {
    const { deps } = nas({ mountWorks: true });
    const onAttempt = vi.fn(async (_state: WorkerNasCheck) => undefined);
    const check = await checkNas(null, { onAttempt }, deps);
    expect(onAttempt).toHaveBeenCalledWith(expect.objectContaining({ connected: false, reconnecting: true }));
    expect(check).toMatchObject({ connected: true, reconnecting: false, failures: 0, recoveredOutage: new Date(START).toISOString() });
  });

  it("연결했다는 답이 와도 정말 읽히지 않으면 연결됐다고 하지 않는다", async () => {
    const { deps } = nas();
    const check = await checkNas(null, {}, { ...deps, mount: async () => true });
    expect(check).toMatchObject({ connected: false, failures: 1 });
    expect(check.reason).toContain("폴더로 열리지 않았어요");
  });

  it("NAS 주소가 없으면 시도하지 않고 끊긴 것만 알린다", async () => {
    const { state, deps } = nas({ env: {} });
    let check = await checkNas(null, {}, deps);
    state.now += minutes(60);
    check = await checkNas(check, {}, deps);
    expect(state.attempts).toEqual([]);
    expect(check).toMatchObject({ connected: false, failures: 0, nextAttemptAt: null, reason: null });
    expect((await checkNas(check, { manual: true }, deps)).reason).toBe(NAS_URL_MISSING);
    // 주소가 없을 때 Finder에서 붙인 것은 워커가 다시 연결했다고 말하지 않는다.
    state.connected = true;
    expect((await checkNas(check, {}, deps)).recoveredOutage).toBeNull();
  });

  it("비밀번호가 들어 있거나 잘못된 주소는 쓰지 않고, 이유에 주소를 적지 않는다", async () => {
    for (const value of ["smb://jake:secret@192.168.0.10/BackUp(RAID)", "http://192.168.0.10/BackUp", "BackUp(RAID)"]) {
      const { url, reason } = readNasUrl({ OLIVIA_NAS_SMB_URL: value });
      expect(url).toBeNull();
      expect(reason).toBeTruthy();
      expect(reason).not.toMatch(/secret|192\.168/);
    }
    expect(readNasUrl({ OLIVIA_NAS_SMB_URL: "smb://jake@192.168.0.10/BackUp(RAID)" }).url).toContain("BackUp(RAID)");
  });

  it("[다시 연결]은 기다리지 않고 한 번만 시도하고, 자동 실패 횟수에는 넣지 않는다", async () => {
    const { state, deps } = nas();
    const first = await checkNas(null, {}, deps);
    const manual = await checkNas(first, { manual: true }, deps);
    expect(state.attempts).toHaveLength(2);
    expect(manual).toMatchObject({ failures: 1, nextAttemptAt: first.nextAttemptAt });
  });
});

describe("워커 자가 점검", () => {
  let home = "";
  beforeEach(async () => { home = await mkdtemp(path.join(tmpdir(), "olivia-self-check-")); vi.stubEnv("OLIVIA_WORKER_STATE_DIR", home); });
  afterEach(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); });

  const setup = (options: Parameters<typeof nas>[0]) => {
    const fake = nas(options);
    const sent: WorkerSelfCheck[] = [];
    const deps: SelfCheckDeps = {
      nas: fake.deps, hermes: async () => true, send: async (check) => { sent.push(structuredClone(check)); },
      disks: async () => [{ id: "workstation", mounted: true, freeBytes: 5, totalBytes: 100 }],
    };
    return { ...fake, deps, sent };
  };
  const due = async () => (Number(await readFile(path.join(home, "self-check-due"), "utf8")) * 1_000 - START) / 60_000;

  it("평소에는 5분 뒤, NAS가 끊겼으면 다음 시도 시각에 맞춰 다시 점검한다", async () => {
    const ok = setup({ connected: true });
    await runSelfCheck({}, ok.deps);
    expect(await due()).toBe(5);
    ok.state.connected = false;
    await runSelfCheck({}, ok.deps);
    expect(await due()).toBe(1);
    expect(ok.sent.map(({ nas: { connected, reconnecting } }) => [connected, reconnecting])).toEqual([[true, false], [false, true], [false, false]]);
  });

  it("서버에 보내지 못해도 끊긴 시각과 실패 횟수를 잃지 않는다", async () => {
    const lost = setup({});
    await expect(runSelfCheck({}, { ...lost.deps, send: async () => { throw new Error("offline"); } })).rejects.toThrow("offline");
    lost.state.now += minutes(2);
    const check = await runSelfCheck({}, lost.deps);
    expect(check.nas).toMatchObject({ failures: 2, disconnectedAt: new Date(START).toISOString() });
  });

  it("버튼으로 맡긴 재연결은 결과와 이유를 돌려준다", async () => {
    await expect(reconnectNasNow(setup({ mountWorks: true }).deps)).resolves.toEqual({ ok: true, connected: true, reason: null });
    const failed = await reconnectNasNow(setup({}).deps);
    expect(failed.connected).toBe(false);
    expect(failed.reason).toContain("키체인");
  });

  it("재연결과 점검은 내부 작업이라 목록과 배지에 나오지 않는다", () => {
    for (const action of [NAS_RECONNECT_ACTION, SELF_CHECK_ACTION]) {
      expect(INTERNAL_REMOTE_JOB_ACTIONS).toContain(action);
      expect(isInternalRemoteJob({ action })).toBe(true);
      expect(createRunnerInvocation({ action, payload: {} } as never, "/repo")).toBeNull();
    }
  });
});
