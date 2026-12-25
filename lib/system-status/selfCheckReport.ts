import { isRemoteWorkerOnline } from "@/lib/remote-jobs/workerPresence";
import { isNasReconnecting, NAS_FAILURES_BEFORE_ASK, parseWorkerSelfCheck, SELF_CHECK_STALE_MS, type WorkerDiskCheck } from "@/lib/remote-jobs/selfCheck";
import type { SystemStatusLevel } from "./types";

export type SelfCheckItemId = "worker" | "nas" | "hermes" | "tunnel" | "workstation" | "agentstation";
export type SelfCheckItem = {
  id: SelfCheckItemId;
  label: string;
  level: SystemStatusLevel;
  state: string;
  /** 문제가 있을 때만: 왜 그런지, 무엇을 하면 되는지 한 줄씩. */
  reason?: string;
  todo?: string;
};
/** PC 상태 패널, 모바일 더보기, 채팅이 함께 쓰는 점검 결과. */
export type SelfCheckReport = {
  /** 맥스튜디오가 스스로 점검한 시각. 아직 받은 결과가 없으면 null. */
  checkedAt: string | null;
  items: SelfCheckItem[];
  nas: { connected: boolean | null; reconnecting: boolean; /** 세 번 연달아 실패해 대표님께 물어볼 끊김의 이름 */ askOutage: string | null };
};
export type SelfCheckWorkerRow = { last_seen_at?: string | null; nas_connected?: boolean | null; self_check?: unknown };

const LOW_DISK_RATIO = 0.1;
const DISK_LABEL: Record<WorkerDiskCheck["id"], string> = { workstation: "Workstation(M.2SSD)", agentstation: "Agentstation(M.2SSD)" };
const MAC_OFF = "맥스튜디오가 응답하지 않아 확인할 수 없어요.";

function capacity(bytes: number) {
  return bytes >= 1e12 ? `${(bytes / 1e12).toFixed(1)}TB` : `${Math.round(bytes / 1e9).toLocaleString("ko-KR")}GB`;
}

function ago(value: string, nowMs: number) {
  const seconds = Math.max(0, Math.round((nowMs - Date.parse(value)) / 1_000));
  if (seconds < 60) return `${seconds}초 전`;
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}분 전`;
  return seconds < 86_400 ? `${Math.floor(seconds / 3_600)}시간 전` : `${Math.floor(seconds / 86_400)}일 전`;
}

function diskItem(id: WorkerDiskCheck["id"], disk: WorkerDiskCheck | undefined, unknownReason: string): SelfCheckItem {
  const base = { id, label: DISK_LABEL[id] };
  if (!disk) return { ...base, level: "unknown", state: "확인 안 됨", reason: unknownReason };
  if (!disk.mounted || disk.freeBytes === null || !disk.totalBytes) {
    return { ...base, level: "error", state: "연결 안 됨", reason: "맥스튜디오에서 이 디스크가 보이지 않아요.", todo: "디스크가 꽂혀 있는지 확인해 주세요." };
  }
  const state = `${capacity(disk.freeBytes)} 남음 · 전체 ${capacity(disk.totalBytes)}`;
  return disk.freeBytes / disk.totalBytes < LOW_DISK_RATIO
    ? { ...base, level: "warning", state, reason: "남은 용량이 10%보다 적어요.", todo: "끝난 촬영 폴더를 NAS로 옮기거나 지워 주세요." }
    : { ...base, level: "ok", state };
}

/** 기록이 아니라 방금 확인한 값만 정상이라고 한다. 확인하지 못한 것은 정상도 고장도 아닌 '확인 안 됨'이다. */
export function buildSelfCheckReport(input: { worker: SelfCheckWorkerRow | null; tunnel: { checked: boolean; online: boolean }; /** 오늘 채팅에서 헤르메스를 부른 횟수. 읽지 못했으면 null */ hermesCallsToday?: number | null; now?: Date }): SelfCheckReport {
  const nowMs = (input.now ?? new Date()).getTime();
  const { worker, tunnel } = input;
  const online = isRemoteWorkerOnline(worker?.last_seen_at, nowMs) === true;
  const saved = parseWorkerSelfCheck(worker?.self_check);
  const fresh = online && saved && nowMs - Date.parse(saved.checkedAt) < SELF_CHECK_STALE_MS ? saved : null;
  const unknownReason = !online ? MAC_OFF : saved ? "맥스튜디오의 점검이 멈춰 있어요. 맥스튜디오 워커를 다시 시작해 주세요." : "아직 점검 결과가 없어요. 맥스튜디오 워커를 업데이트하면 보여요.";

  const connected = online ? worker?.nas_connected ?? null : null;
  const reconnecting = online && connected !== true && isNasReconnecting(saved, nowMs);
  const nasCheck = connected === false ? fresh?.nas : undefined;

  const items: SelfCheckItem[] = [
    online && worker?.last_seen_at
      ? { id: "worker", label: "맥스튜디오 워커", level: "ok", state: `돌고 있어요 · ${ago(worker.last_seen_at, nowMs)} 응답` }
      : { id: "worker", label: "맥스튜디오 워커", level: "error", state: "응답 없음", reason: worker?.last_seen_at ? `마지막 응답이 ${ago(worker.last_seen_at, nowMs)}이에요.` : "아직 한 번도 응답한 적이 없어요.", todo: "맥스튜디오가 켜져 있고 OliviaWorker가 실행 중인지 확인해 주세요." },
    reconnecting ? { id: "nas", label: "NAS · BackUp(RAID)", level: "unknown", state: "NAS 다시 연결 중" }
      : connected === true ? { id: "nas", label: "NAS · BackUp(RAID)", level: "ok", state: "연결됨" }
        : connected === false ? { id: "nas", label: "NAS · BackUp(RAID)", level: "error", state: "연결 안 됨", reason: nasCheck?.reason ?? "맥스튜디오에 NAS가 붙어 있지 않아요.", todo: "[다시 연결]을 누르거나 맥스튜디오 Finder에서 연결해 주세요." }
          : { id: "nas", label: "NAS · BackUp(RAID)", level: "unknown", state: "확인 안 됨", reason: online ? unknownReason : MAC_OFF },
    // 밖에서 헤르메스까지 응답이 왔으면 헤르메스는 돌고 있는 것이다.
    tunnel.online || fresh?.hermes.ok ? { id: "hermes", label: "헤르메스", level: "ok", state: "응답함" }
      : fresh ? { id: "hermes", label: "헤르메스", level: "error", state: "응답 없음", reason: "맥스튜디오 안에서 헤르메스가 대답하지 않아요.", todo: "맥스튜디오에서 헤르메스를 다시 시작해 주세요." }
        : { id: "hermes", label: "헤르메스", level: "unknown", state: "확인 안 됨", reason: unknownReason },
    tunnel.online ? { id: "tunnel", label: "외부 연결(터널)", level: "ok", state: "응답함" }
      : !tunnel.checked ? { id: "tunnel", label: "외부 연결(터널)", level: "error", state: "설정 없음", reason: "서버에 맥스튜디오 주소나 열쇠가 없어요.", todo: "Vercel에 HERMES_BASE_URL과 HERMES_API_SECRET이 있는지 확인해 주세요." }
        : fresh?.hermes.ok ? { id: "tunnel", label: "외부 연결(터널)", level: "error", state: "응답 없음", reason: "맥스튜디오는 켜져 있는데 밖에서 들어가는 길이 끊겼어요.", todo: "맥스튜디오에서 터널(cloudflared)을 다시 시작해 주세요." }
          : { id: "tunnel", label: "외부 연결(터널)", level: "unknown", state: "확인 안 됨", reason: online ? "헤르메스가 대답하지 않아 길이 열려 있는지 알 수 없어요." : MAC_OFF },
    diskItem("workstation", fresh?.disks.find(({ id }) => id === "workstation"), fresh ? "맥스튜디오에 이 디스크의 위치가 설정돼 있지 않아요." : unknownReason),
    diskItem("agentstation", fresh?.disks.find(({ id }) => id === "agentstation"), fresh ? "맥스튜디오에 이 디스크의 위치가 설정돼 있지 않아요." : unknownReason),
  ];
  if (typeof input.hermesCallsToday === "number") {
    const hermes = items.find(({ id }) => id === "hermes")!;
    hermes.state += ` · 오늘 호출 ${input.hermesCallsToday.toLocaleString("ko-KR")}회`;
  }
  return {
    checkedAt: saved?.checkedAt ?? null, items,
    nas: { connected, reconnecting, askOutage: nasCheck && nasCheck.failures >= NAS_FAILURES_BEFORE_ASK ? nasCheck.disconnectedAt : null },
  };
}

export const isSelfCheckProblem = ({ level }: Pick<SelfCheckItem, "level">) => level === "error" || level === "warning";
