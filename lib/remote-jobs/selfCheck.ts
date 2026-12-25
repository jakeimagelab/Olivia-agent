/** 맥스튜디오 워커가 5분마다, 그리고 [다시 확인]을 누를 때 보내는 점검 결과. */
export type WorkerNasCheck = {
  connected: boolean;
  /** 다시 연결을 시도하는 동안에만 true. */
  reconnecting: boolean;
  /** 끊긴 것을 처음 본 시각. 같은 끊김인지 가르는 이름으로도 쓴다. */
  disconnectedAt: string | null;
  /** 이번 끊김에서 자동 재연결이 연달아 실패한 횟수. */
  failures: number;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  /** 마지막으로 다시 연결하지 못한 이유. */
  reason: string | null;
  /** 워커가 다시 연결한 마지막 끊김(disconnectedAt). 채팅에 한 줄만 남기려고 보낸다. */
  recoveredOutage: string | null;
};
export type WorkerDiskCheck = { id: "workstation" | "agentstation"; mounted: boolean; freeBytes: number | null; totalBytes: number | null };
export type WorkerSelfCheck = {
  version: 1;
  checkedAt: string;
  nas: WorkerNasCheck;
  hermes: { ok: boolean };
  disks: WorkerDiskCheck[];
};

export const SELF_CHECK_INTERVAL_MS = 5 * 60_000;
/** 이보다 오래된 결과는 지금 상태라고 말하지 않는다. */
export const SELF_CHECK_STALE_MS = 12 * 60_000;
/** 시도 하나는 30초를 넘지 않는다. 중간에 꺼진 워커의 '연결 중'을 계속 믿지 않는다. */
export const NAS_RECONNECTING_STALE_MS = 2 * 60_000;
export const NAS_FAILURES_BEFORE_ASK = 3;

const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const iso = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const amount = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

/** 저장된 값이나 워커가 보낸 값을 읽는다. 모르는 모양이면 null. */
export function parseWorkerSelfCheck(value: unknown): WorkerSelfCheck | null {
  const source = record(value);
  const nas = record(source?.nas);
  const checkedAt = iso(source?.checkedAt);
  if (source?.version !== 1 || !checkedAt || typeof nas?.connected !== "boolean" || !Array.isArray(source.disks)) return null;
  return {
    version: 1, checkedAt,
    nas: {
      connected: nas.connected, reconnecting: nas.reconnecting === true,
      disconnectedAt: iso(nas.disconnectedAt), failures: Math.trunc(amount(nas.failures) ?? 0),
      lastAttemptAt: iso(nas.lastAttemptAt), nextAttemptAt: iso(nas.nextAttemptAt),
      reason: typeof nas.reason === "string" ? nas.reason.slice(0, 300) : null, recoveredOutage: iso(nas.recoveredOutage),
    },
    hermes: { ok: record(source.hermes)?.ok === true },
    disks: source.disks.slice(0, 4).flatMap((value): WorkerDiskCheck[] => {
      const disk = record(value);
      if (disk?.id !== "workstation" && disk?.id !== "agentstation") return [];
      return [{ id: disk.id, mounted: disk.mounted === true, freeBytes: amount(disk.freeBytes), totalBytes: amount(disk.totalBytes) }];
    }),
  };
}

export function isNasReconnecting(check: WorkerSelfCheck | null, nowMs = Date.now()): boolean {
  return Boolean(check?.nas.reconnecting && nowMs - Date.parse(check.checkedAt) < NAS_RECONNECTING_STALE_MS);
}
