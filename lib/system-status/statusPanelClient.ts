import type { StatusPanelData } from "./panelTypes";

const STATUS_PANEL_CLIENT_TTL_MS = 15_000;

let cached: { expiresAt: number; data: StatusPanelData } | null = null;
let inFlight: Promise<StatusPanelData> | null = null;
let inFlightFresh = false;
const listeners = new Set<() => void>();

export function readHermesState() {
  const level = cached?.data.diagnostics?.items?.find(({ id }) => id === "hermes_health")?.level;
  return level === "ok" ? "online" : level === "error" ? "offline" : "checking";
}

export function subscribeHermesState(listener: () => void) {
  listeners.add(listener);
  void loadStatusPanelData().catch(() => undefined);
  return () => { listeners.delete(listener); };
}

/**
 * 한 OS 화면 안의 여러 위젯이 같은 상태 API를 동시에 호출하지 않게 한다.
 * 서버 캐시와 별개로 브라우저 탭 안에서도 요청 하나만 유지한다.
 */
export function loadStatusPanelData(options: { force?: boolean } = {}) {
  const now = Date.now();
  if (!options.force && cached && cached.expiresAt > now) return Promise.resolve(cached.data);
  // 상태를 바꾸기 전에 떠난 요청의 답은 이미 옛것이라 강제 새로고침에 쓰지 않는다.
  if (inFlight && (!options.force || inFlightFresh)) return inFlight;

  const request: Promise<StatusPanelData> = fetch(`/api/olivia-os/status-panel${options.force ? "?fresh=1" : ""}`, {
    cache: "no-store",
  }).then(async (response) => {
    const body = await response.json().catch(() => null) as (StatusPanelData & { error?: string }) | null;
    if (!response.ok || !body?.ok) throw new Error(body?.error || "상태를 불러오지 못했습니다.");
    if (inFlight === request) {
      cached = { expiresAt: Date.now() + STATUS_PANEL_CLIENT_TTL_MS, data: body };
      for (const listener of listeners) listener();
    }
    return body;
  }).finally(() => {
    if (inFlight === request) inFlight = null;
  });
  inFlight = request;
  inFlightFresh = Boolean(options.force);

  return request;
}

export function clearStatusPanelClientCache() {
  cached = null;
  for (const listener of listeners) listener();
}
