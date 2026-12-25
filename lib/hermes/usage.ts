import { AsyncLocalStorage } from "node:async_hooks";

/** 채팅 한 턴에서 헤르메스를 부른 횟수와 보낸 글자 수(대략). 도구 목록은 헤르메스가 따로 붙이므로 들어 있지 않다. */
export type HermesTurnUsage = { calls: number; sentChars: number };

const turn = new AsyncLocalStorage<HermesTurnUsage>();

export function trackHermesUsage<T>(run: () => T): T {
  return turn.run({ calls: 0, sentChars: 0 }, run);
}

export function recordHermesCall(sentBody: string) {
  const usage = turn.getStore();
  if (!usage) return;
  usage.calls += 1;
  usage.sentChars += sentBody.length;
}

export function currentHermesUsage(): HermesTurnUsage | undefined {
  const usage = turn.getStore();
  return usage && { ...usage };
}
