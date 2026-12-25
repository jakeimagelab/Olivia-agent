/** 모바일 화면의 서버 요청. 실패하면 서버가 준 이유로 오류를 낸다. */
export async function mobileRequest<T = Record<string, any>>(url: string, init: { method?: string; body?: unknown; keepalive?: boolean; signal?: AbortSignal } = {}, failure = "처리하지 못했어요. 다시 눌러 주세요."): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    method: init.method,
    signal: init.signal,
    keepalive: init.keepalive,
    ...(init.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) }),
  });
  const payload = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
  if (!response.ok || !payload?.ok) throw new Error(payload?.error || failure);
  return payload as T;
}

export const reasonOf = (error: unknown, fallback = "처리하지 못했어요. 다시 눌러 주세요.") => error instanceof Error && error.message ? error.message : fallback;
