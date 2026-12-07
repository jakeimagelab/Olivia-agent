"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ContiSaveStatus } from "@/components/conti/v2/types";
import type { HospitalScene, HospitalSceneFields } from "@/lib/conti/hospitalSceneFields";

type SavedScenes = { scenes: HospitalScene[]; editedAt: string };

export function useHospitalScenes(token: string, initialScenes: HospitalScene[]) {
  const [scenes, setScenes] = useState(initialScenes);
  const [status, setStatus] = useState<ContiSaveStatus>("idle");
  const [error, setError] = useState("");
  const [editedAt, setEditedAt] = useState("");
  const scenesRef = useRef(initialScenes);
  const pendingRef = useRef(new Map<string, HospitalSceneFields>());
  const inFlightRef = useRef<Promise<boolean> | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const publish = useCallback((next: HospitalScene[]) => {
    scenesRef.current = next;
    setScenes(next);
  }, []);

  const request = useCallback(async (method: "PATCH" | "POST" | "DELETE", body: object): Promise<SavedScenes> => {
    const response = await fetch(`/api/conti/shares/${token}`, {
      method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) throw new Error(data.error ?? "장면을 저장하지 못했습니다.");
    return data;
  }, [token]);

  const accept = useCallback(({ scenes: saved, editedAt: time }: SavedScenes) => {
    const current = new Map(scenesRef.current.map((scene) => [scene.id, scene]));
    for (const scene of saved) current.set(scene.id, { ...scene, ...pendingRef.current.get(scene.id) });
    publish([...current.values()].sort((left, right) => left.sort - right.sort || left.id.localeCompare(right.id)));
    setEditedAt(time);
    setStatus(pendingRef.current.size ? "dirty" : "saved");
  }, [publish]);

  const flush = useCallback(async function flushPending(): Promise<boolean> {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    if (inFlightRef.current) {
      if (!await inFlightRef.current) return false;
      return flushPending();
    }
    const entries = [...pendingRef.current];
    if (!entries.length) return true;
    pendingRef.current.clear();
    setStatus("saving"); setError("");

    const task = (async () => {
      try {
        const byId = new Map(scenesRef.current.map((scene) => [scene.id, scene]));
        accept(await request("PATCH", {
          scenes: entries.map(([id, fields]) => ({ id, baseUpdatedAt: byId.get(id)?.updated_at, ...fields })),
        }));
        return true;
      } catch (caught) {
        for (const [id, fields] of entries) pendingRef.current.set(id, { ...fields, ...pendingRef.current.get(id) });
        setStatus("failed");
        setError(caught instanceof Error ? caught.message : "장면을 저장하지 못했습니다.");
        return false;
      }
    })();
    inFlightRef.current = task;
    try { return await task; }
    finally { inFlightRef.current = null; }
  }, [accept, request]);

  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const change = useCallback((sceneId: string, patch: HospitalSceneFields) => {
    pendingRef.current.set(sceneId, { ...pendingRef.current.get(sceneId), ...patch });
    publish(scenesRef.current.map((scene) => scene.id === sceneId ? { ...scene, ...patch } : scene));
    setStatus("dirty");
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => { void flush(); }, 1000);
  }, [flush, publish]);

  async function mutate(action: () => Promise<SavedScenes>) {
    if (inFlightRef.current || !await flush() || inFlightRef.current) return;
    setStatus("saving"); setError("");
    const task = (async () => {
      try {
        accept(await action());
        return true;
      } catch (caught) {
        setStatus("failed");
        setError(caught instanceof Error ? caught.message : "장면을 저장하지 못했습니다.");
        return false;
      }
    })();
    inFlightRef.current = task;
    try { await task; }
    finally { inFlightRef.current = null; }
  }

  function add() {
    return mutate(() => request("POST", { name: "새 장면" }));
  }

  function requestDeletion(sceneId: string) {
    return mutate(() => request("DELETE", {
      id: sceneId, baseUpdatedAt: scenesRef.current.find((scene) => scene.id === sceneId)?.updated_at,
    }));
  }

  function move(sceneId: string, direction: -1 | 1) {
    return mutate(() => {
      const order = [...scenesRef.current];
      const position = order.findIndex((scene) => scene.id === sceneId);
      const target = position + direction;
      if (position === -1 || target < 0 || target >= order.length) throw new Error("변경할 장면 순서를 확인해 주세요.");
      const [scene] = order.splice(position, 1);
      order.splice(target, 0, scene);
      return request("PATCH", { sceneOrder: order.map(({ id, updated_at }) => ({ id, baseUpdatedAt: updated_at })) });
    });
  }

  return { scenes, status, error, editedAt, flush, change, add, requestDeletion, move };
}

export type HospitalSceneController = ReturnType<typeof useHospitalScenes>;
