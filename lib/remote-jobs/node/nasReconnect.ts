import { execFile } from "node:child_process";
import { isNasConnected } from "@/lib/remote-jobs/node/nasMount";
import { configuredNasRoot } from "@/lib/remote-jobs/nasRoot";
import type { WorkerNasCheck } from "@/lib/remote-jobs/selfCheck";

const MOUNT_TIMEOUT_MS = 30_000;
/** 실패한 뒤 다음 시도까지: 1분, 5분, 15분, 이후 15분마다. */
const RETRY_MINUTES = [1, 5, 15];

export const NAS_URL_MISSING = "맥스튜디오에 NAS 주소(OLIVIA_NAS_SMB_URL)가 아직 없어서 다시 연결할 수 없어요. 맥스튜디오 Finder에서 연결해 주세요.";
const NAS_URL_WRONG = "맥스튜디오에 적힌 NAS 주소가 올바르지 않아요. smb://로 시작하는 주소인지 확인해 주세요.";
const NAS_URL_HAS_PASSWORD = "NAS 주소에 비밀번호가 들어 있어 쓰지 않았어요. 주소에서 비밀번호를 지우고, 비밀번호는 키체인에 저장해 주세요.";
const MOUNT_FAILED = "NAS가 켜져 있는지, 맥스튜디오 키체인에 NAS 로그인이 저장돼 있는지 확인해 주세요.";

export const CONNECTED_NAS: WorkerNasCheck = {
  connected: true, reconnecting: false, disconnectedAt: null, failures: 0,
  lastAttemptAt: null, nextAttemptAt: null, reason: null, recoveredOutage: null,
};

export function nextRetryAt(failures: number, nowMs: number): string {
  const minutes = RETRY_MINUTES[Math.min(Math.max(failures, 1), RETRY_MINUTES.length) - 1];
  return new Date(nowMs + minutes * 60_000).toISOString();
}

/** 주소가 없으면 url도 reason도 없다. 잘못된 주소는 쓰지 않고 이유만 돌려준다(주소는 어디에도 적지 않는다). */
export function readNasUrl(env: Record<string, string | undefined> = process.env): { url: string | null; reason: string | null } {
  const value = env.OLIVIA_NAS_SMB_URL?.trim();
  if (!value) return { url: null, reason: null };
  let parsed: URL;
  try { parsed = new URL(value); } catch { return { url: null, reason: NAS_URL_WRONG }; }
  if (parsed.protocol !== "smb:" || !parsed.hostname || parsed.pathname.length < 2) return { url: null, reason: NAS_URL_WRONG };
  return parsed.password ? { url: null, reason: NAS_URL_HAS_PASSWORD } : { url: value, reason: null };
}

/** macOS 키체인에 저장된 로그인으로 연결한다. 주소는 스크립트에 끼워 넣지 않고 인자로 넘긴다. */
function mountVolume(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("/usr/bin/osascript", ["-e", "on run argv", "-e", "mount volume (item 1 of argv)", "-e", "end run", url],
      { timeout: MOUNT_TIMEOUT_MS, killSignal: "SIGKILL" }, (error) => resolve(!error));
  });
}

export type NasDeps = {
  now: () => number;
  isConnected: () => Promise<boolean>;
  mount: (url: string) => Promise<boolean>;
  env: Record<string, string | undefined>;
};
export const nasDeps: NasDeps = { now: Date.now, isConnected: () => isNasConnected({ fresh: true }), mount: mountVolume, env: process.env };

/** 한 번 시도하고, 정말 읽히는지까지 본 뒤에만 연결됐다고 한다. */
async function attempt(url: string, deps: NasDeps): Promise<string | null> {
  const mounted = await deps.mount(url);
  if (await deps.isConnected()) return null;
  return mounted ? `NAS에는 연결됐지만 ${configuredNasRoot()} 폴더로 열리지 않았어요. 맥스튜디오 Finder에서 NAS를 추출한 뒤 다시 연결해 주세요.` : MOUNT_FAILED;
}

/**
 * NAS를 확인하고, 끊겼으면 정해진 간격에 맞춰 다시 연결한다. 주소가 없으면 끊긴 것만 알린다.
 * manual: 간격과 상관없이 지금 한 번만 시도한다. 자동 실패 횟수와 다음 자동 시도는 바꾸지 않는다.
 */
export async function checkNas(previous: WorkerNasCheck | null, options: { manual?: boolean; onAttempt?: (state: WorkerNasCheck) => Promise<void> } = {}, deps: NasDeps = nasDeps): Promise<WorkerNasCheck> {
  const before = previous ?? CONNECTED_NAS;
  // 이번 끊김에서 한 번이라도 다시 연결을 시도했을 때만 "다시 연결됐어요"를 남긴다.
  if (await deps.isConnected()) return { ...CONNECTED_NAS, recoveredOutage: before.lastAttemptAt ? before.disconnectedAt : before.recoveredOutage };

  const { url, reason } = readNasUrl(deps.env);
  const outage: WorkerNasCheck = {
    ...before, connected: false, reconnecting: false,
    disconnectedAt: before.disconnectedAt ?? new Date(deps.now()).toISOString(),
  };
  if (!url) return { ...outage, failures: 0, nextAttemptAt: null, reason: reason ?? (options.manual ? NAS_URL_MISSING : null) };
  if (!options.manual && outage.nextAttemptAt && deps.now() < Date.parse(outage.nextAttemptAt)) return outage;

  const lastAttemptAt = new Date(deps.now()).toISOString();
  await options.onAttempt?.({ ...outage, reconnecting: true, lastAttemptAt });
  const failure = await attempt(url, deps);
  if (failure === null) return { ...CONNECTED_NAS, recoveredOutage: outage.disconnectedAt };
  const failures = outage.failures + (options.manual ? 0 : 1);
  return {
    ...outage, lastAttemptAt, reason: failure, failures,
    nextAttemptAt: options.manual && outage.nextAttemptAt ? outage.nextAttemptAt : nextRetryAt(failures, deps.now()),
  };
}
