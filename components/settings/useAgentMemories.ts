"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { MemoryRule } from "@/lib/olivia/memory/rules";
import { mobileRequest, reasonOf } from "@/lib/olivia/mobile/request";

const REFRESH_MS = 5_000;
const API = "/api/agent-memories";

/** 올리비아 기억 목록. PC와 모바일이 같은 목록과 같은 동작을 쓴다. */
export function useAgentMemories() {
  const [rules, setRules] = useState<MemoryRule[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busyId, setBusyId] = useState("");
  // 저장하는 동안 떠난 조회의 답은 옛 목록이라 쓰지 않는다.
  const revision = useRef(0);

  const load = useCallback(async () => {
    const started = revision.current;
    try {
      const { rules: next } = await mobileRequest<{ rules: MemoryRule[] }>(API, {}, "규칙을 불러오지 못했어요.");
      if (started !== revision.current) return;
      setRules(next);
      setLoadError("");
    } catch (error) {
      if (started === revision.current) setLoadError(reasonOf(error));
    }
  }, []);

  // 채팅에서 가르친 규칙이 열어 둔 화면에도 바로 보이게 한다.
  useEffect(() => {
    void load();
    const refresh = () => { if (document.visibilityState === "visible") void load(); };
    const timer = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [load]);

  const change = useCallback(async <T,>(id: string, run: () => Promise<T>, apply: (result: T, current: MemoryRule[]) => MemoryRule[]): Promise<T> => {
    revision.current += 1;
    setBusyId(id);
    try {
      const result = await run();
      setRules((current) => apply(result, current ?? []));
      return result;
    } finally {
      revision.current += 1;
      setBusyId("");
    }
  }, []);

  const replace = ({ rule }: { rule: MemoryRule }, current: MemoryRule[]) => current.map((item) => item.id === rule.id ? rule : item);
  const insert = ({ rule }: { rule: MemoryRule }, current: MemoryRule[]) => [rule, ...current.filter(({ id }) => id !== rule.id)]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));

  return {
    rules, loadError, busyId, reload: load,
    add: (text: string) => change("new", () => mobileRequest<{ rule: MemoryRule }>(API, { method: "POST", body: { text } }, "규칙을 저장하지 못했어요."), insert),
    edit: (id: string, text: string) => change(id, () => mobileRequest<{ rule: MemoryRule }>(`${API}/${id}`, { method: "PATCH", body: { text } }, "규칙을 고치지 못했어요."), replace),
    setActive: (id: string, active: boolean) => change(id, () => mobileRequest<{ rule: MemoryRule }>(`${API}/${id}`, { method: "PATCH", body: { active } }, "바꾸지 못했어요."), replace),
    remove: (id: string) => change(id, () => mobileRequest<{ removed: Record<string, unknown> }>(`${API}/${id}`, { method: "DELETE" }, "규칙을 지우지 못했어요."), (_result, current) => current.filter((item) => item.id !== id)),
    restore: (removed: Record<string, unknown>) => change("new", () => mobileRequest<{ rule: MemoryRule }>(API, { method: "POST", body: { restore: removed } }, "규칙을 되돌리지 못했어요."), insert),
  };
}
