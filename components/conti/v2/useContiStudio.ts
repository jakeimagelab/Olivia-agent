"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deriveContiChecklist } from "@/lib/conti/deriveChecklist";
import { deriveContiSchedule } from "@/lib/conti/deriveSchedule";
import { normalizeContiStudioState, type ContiFieldCardSize, type ContiStudioState } from "@/lib/conti/studioState";
import type { ContiDoctor, ContiEditableSceneField, ContiMedia, ContiSaveStatus, ContiSceneRow, ContiStudioDocument } from "@/components/conti/v2/types";
import type { ContiSceneRecommendation } from "@/lib/conti/sceneRecommendations";
import type { ContiShotType } from "@/lib/conti/shotType";
import { CONTI_SCENE_CONFLICT } from "@/lib/conti/hospitalSceneFields";

type ScenePatch = { shoot_day_id?: string | null; fields?: Partial<Record<ContiEditableSceneField, string | number | null>>; group_id?: string | null; completed?: boolean; media?: ContiMedia; shot_type?: ContiShotType | null };
function mergeScenePatches(earlier: ScenePatch, later: ScenePatch): ScenePatch {
  return {
    ...earlier,
    ...later,
    ...(earlier.fields || later.fields ? { fields: { ...earlier.fields, ...later.fields } } : {}),
  };
}

type HistorySnapshot = Pick<ContiStudioDocument, "scenes" | "studioState">;

function cloneHistorySnapshot(document: ContiStudioDocument): HistorySnapshot {
  return { scenes: structuredClone(document.scenes), studioState: structuredClone(document.studioState) };
}

async function readDocument(runId: string): Promise<ContiStudioDocument> {
  const response = await fetch(`/api/conti/runs/${runId}`, { cache: "no-store" });
  const body = await response.json();
  if (!response.ok || !body.ok) throw new Error(body.error ?? "콘티를 불러오지 못했습니다.");
  const storedDoctors = Array.isArray(body.run?.doctors) ? body.run.doctors : [];
  const legacyDoctorCount = Math.max(1, Number(body.run?.doctor_count) || 1);
  return {
    run: { ...body.run, doctors: storedDoctors.length ? storedDoctors : Array.from({ length: legacyDoctorCount }, (_, index) => ({ id: `legacy-doctor-${index + 1}`, name: `의료진 ${index + 1}`, surgeries: [], note: "", day: null })) },
    groups: body.groups ?? [],
    shootDays: body.shootDays ?? [],
    scenes: (body.scenes ?? []).map((scene: Record<string, unknown>) => ({ ...scene, completed: Boolean(scene.completed), preparation_text: scene.preparation_text ?? "" })),
    studioState: normalizeContiStudioState(body.run?.studio_state),
  };
}

export function useContiStudio(runId: string | null) {
  const [document, setDocument] = useState<ContiStudioDocument | null>(null);
  const [loading, setLoading] = useState(Boolean(runId));
  const [error, setError] = useState("");
  const [saveStatus, setSaveStatus] = useState<ContiSaveStatus>("idle");
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const [historyRevision, setHistoryRevision] = useState(0);
  const [sharing, setSharing] = useState<{ active: boolean; editedAt: string | null }>({ active: false, editedAt: null });

  const documentRef = useRef(document);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scenePatchesRef = useRef(new Map<string, ScenePatch>());
  const sceneVersionsRef = useRef(new Map<string, string>());
  const pendingSaveRef = useRef<Promise<boolean> | null>(null);
  const loadSequence = useRef(0);
  const orderDirtyRef = useRef(false);
  const studioDirtyRef = useRef(false);
  const runDirtyRef = useRef(false);
  const mutationVersionRef = useRef(0);
  const flushRef = useRef<() => Promise<boolean>>(async () => false);
  const undoRef = useRef<HistorySnapshot[]>([]);
  const redoRef = useRef<HistorySnapshot[]>([]);

  useEffect(() => { documentRef.current = document; }, [document]);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    await pendingSaveRef.current;
    if (sequence !== loadSequence.current) return;
    scenePatchesRef.current.clear(); orderDirtyRef.current = false; studioDirtyRef.current = false; runDirtyRef.current = false;
    if (!runId) { setDocument(null); documentRef.current = null; setLoading(false); return; }
    setLoading(true); setError(""); setSaveStatus("idle");
    try {
      const next = await readDocument(runId);
      if (sequence !== loadSequence.current) return;
      sceneVersionsRef.current = new Map(next.scenes.flatMap(({ id, updated_at }) => updated_at ? [[id, updated_at]] : []));
      setDocument(next); documentRef.current = next;
      const savedAt = [next.run.updated_at, ...next.scenes.map((scene) => scene.updated_at)].reduce((latest, value) => Math.max(latest, Date.parse(value ?? "") || 0), 0);
      setLastSavedAt(savedAt ? new Date(savedAt) : null);
      undoRef.current = []; redoRef.current = []; setHistoryRevision((value) => value + 1);
    } catch (caught) {
      if (sequence === loadSequence.current) setError(caught instanceof Error ? caught.message : "콘티를 불러오지 못했습니다.");
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }, [runId]);

  const refreshSharedChanges = useCallback(async () => {
    const hasDraft = () => pendingSaveRef.current || scenePatchesRef.current.size || orderDirtyRef.current || studioDirtyRef.current || runDirtyRef.current;
    if (!runId || hasDraft() || documentRef.current?.run.id !== runId) return false;
    const sequence = loadSequence.current;
    const version = mutationVersionRef.current;
    try {
      const next = await readDocument(runId);
      if (hasDraft() || version !== mutationVersionRef.current || sequence !== loadSequence.current) return false;
      const versions = sceneVersionsRef.current;
      if (next.scenes.length !== versions.size || next.scenes.some(({ id, updated_at }) => updated_at !== versions.get(id))) {
        undoRef.current = []; redoRef.current = []; setHistoryRevision((value) => value + 1);
      }
      sceneVersionsRef.current = new Map(next.scenes.flatMap(({ id, updated_at }) => updated_at ? [[id, updated_at]] : []));
      documentRef.current = next; setDocument(next);
      return true;
    } catch {
      return false;
    }
  }, [runId]);

  const refreshShareStatus = useCallback(async (signal?: AbortSignal) => {
    if (!runId) return null;
    try {
      const response = await fetch(`/api/conti/runs/${runId}/share`, { cache: "no-store", signal });
      const data = await response.json();
      if (!response.ok || !data.ok || signal?.aborted || documentRef.current?.run.id !== runId) return null;
      const next = { active: Boolean(data.shared), editedAt: typeof data.editedAt === "string" ? data.editedAt : null };
      setSharing((current) => current.active === next.active && current.editedAt === next.editedAt ? current : next);
      return next;
    } catch { return null; }
  }, [runId]);

  useEffect(() => { void load(); }, [load]);
  const documentId = document?.run.id;
  useEffect(() => {
    setSharing({ active: false, editedAt: null });
    if (!runId || documentId !== runId) return;
    const abort = new AbortController();
    let syncedAt: string | null = null;
    let checking = false;
    async function checkSharing() {
      if (checking || window.document.hidden || abort.signal.aborted) return;
      checking = true;
      try {
        const next = await refreshShareStatus(abort.signal);
        if (next && next.editedAt !== syncedAt && await refreshSharedChanges()) syncedAt = next.editedAt;
      } finally { checking = false; }
    }
    void checkSharing();
    const timer = window.setInterval(checkSharing, 12000);
    window.addEventListener("focus", checkSharing);
    return () => { abort.abort(); window.clearInterval(timer); window.removeEventListener("focus", checkSharing); };
  }, [documentId, runId, refreshSharedChanges, refreshShareStatus]);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  // Hermes(콘티 V2 tool: update_conti_scene_v2/add_conti_scene_v2/remove_conti_scene_v2 등)가
  // 이 run을 수정하면 actionRouter.ts의 REFRESH_RESOURCE가 이 이벤트를 쏜다(resource는
  // oliviaToolBridge.ts의 inferResource()가 tool 이름에 "conti"가 있으면 자동으로 "conti"로
  // 추론) — QuoteBuilder.tsx/ContractBuilder.tsx와 동일한 패턴을 그대로 따른다. 화면을 새로고침
  // 하지 않아도 채팅에서 바꾼 장면이 즉시 보이게 하는 게 목적이다(Phase 2 §2).
  useEffect(() => {
    if (!runId) return;
    const onRefresh = (event: Event) => {
      const detail = (event as CustomEvent).detail as { resource?: string; resourceId?: string } | undefined;
      if (pendingSaveRef.current || scenePatchesRef.current.size || orderDirtyRef.current || studioDirtyRef.current || runDirtyRef.current) return;
      if ((!detail?.resource || detail.resource === "conti") && (!detail?.resourceId || detail.resourceId === runId)) void load();
    };
    window.addEventListener("olivia-resource-refresh", onRefresh);
    return () => window.removeEventListener("olivia-resource-refresh", onRefresh);
  }, [runId, load]);

  const scheduleSave = useCallback(() => {
    mutationVersionRef.current += 1;
    setSaveStatus("dirty");
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => { void flushRef.current(); }, 1000);
  }, []);

  const pushHistory = useCallback(() => {
    const current = documentRef.current;
    if (!current) return;
    undoRef.current = [...undoRef.current.slice(-49), cloneHistorySnapshot(current)];
    redoRef.current = [];
    setHistoryRevision((value) => value + 1);
  }, []);

  const queueScenePatch = useCallback((sceneId: string, patch: ScenePatch) => {
    const previous = scenePatchesRef.current.get(sceneId) ?? {};
    scenePatchesRef.current.set(sceneId, mergeScenePatches(previous, patch));
  }, []);

  const flushSave = useCallback(async function flushPending(): Promise<boolean> {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    if (pendingSaveRef.current) {
      if (!await pendingSaveRef.current) return false;
      return flushPending();
    }
    const current = documentRef.current;
    if (!runId || !current || current.run.id !== runId) return false;
    const startVersion = mutationVersionRef.current;
    const sequence = loadSequence.current;
    const patches = new Map(scenePatchesRef.current);
    let orderPending = orderDirtyRef.current;
    let studioPending = studioDirtyRef.current;
    let runPending = runDirtyRef.current;
    scenePatchesRef.current.clear(); orderDirtyRef.current = false; studioDirtyRef.current = false; runDirtyRef.current = false;
    if (!patches.size && !orderPending && !studioPending && !runPending) {
      setSaveStatus("saved");
      return true;
    }
    setSaveStatus("saving"); setError("");
    const versions = sceneVersionsRef.current;
    const rememberVersion = (scene: ContiSceneRow) => { if (scene.updated_at) versions.set(scene.id, scene.updated_at); };
    async function save(url: string, patch: object) {
      const response = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.ok) throw new Error(body.error ?? "콘티 저장에 실패했습니다.");
      return body;
    }
    const task = (async () => {
      try {
        const responses = await Promise.allSettled([...patches].map(async ([sceneId, patch]) => {
          const body = await save(`/api/conti/scenes/${sceneId}`, { ...patch, baseUpdatedAt: versions.get(sceneId) });
          rememberVersion(body.scene);
          patches.delete(sceneId);
        }));
        const failure = responses.find((item): item is PromiseRejectedResult => item.status === "rejected");
        if (failure) throw failure.reason;
        if (orderPending && current.scenes.length) {
          const sceneOrder = current.scenes.map(({ id }) => ({ id, baseUpdatedAt: versions.get(id) }));
          const body = await save(`/api/conti/runs/${runId}/reorder`, sceneOrder.every((row) => row.baseUpdatedAt)
            ? { sceneOrder }
            : { orderedSceneIds: sceneOrder.map(({ id }) => id) });
          (body.scenes as ContiSceneRow[]).forEach(rememberVersion);
        }
        orderPending = false;
        if (studioPending || runPending) {
          await save(`/api/conti/runs/${runId}`, {
            ...(studioPending ? { studioState: current.studioState } : {}),
            ...(runPending ? { doctors: current.run.doctors ?? [] } : {}),
          });
          studioPending = false; runPending = false;
        }
        const verified = mutationVersionRef.current === startVersion ? await readDocument(runId) : null;
        if (sequence !== loadSequence.current) return true;
        if (verified && mutationVersionRef.current === startVersion) {
          if (verified.scenes.length !== versions.size || verified.scenes.some(({ id, updated_at }) => updated_at !== versions.get(id))) {
            undoRef.current = []; redoRef.current = []; setHistoryRevision((value) => value + 1);
          }
          sceneVersionsRef.current = new Map(verified.scenes.flatMap(({ id, updated_at }) => updated_at ? [[id, updated_at]] : []));
          setDocument(verified); documentRef.current = verified;
          setSaveStatus("saved"); setLastSavedAt(new Date());
        } else {
          setSaveStatus("dirty");
          if (!timerRef.current) timerRef.current = setTimeout(() => { void flushRef.current(); }, 1000);
        }
        return true;
      } catch (caught) {
        if (sequence !== loadSequence.current) return false;
        for (const [sceneId, patch] of patches) scenePatchesRef.current.set(sceneId, mergeScenePatches(patch, scenePatchesRef.current.get(sceneId) ?? {}));
        orderDirtyRef.current ||= orderPending;
        studioDirtyRef.current ||= studioPending;
        runDirtyRef.current ||= runPending;
        setSaveStatus("failed");
        setError(caught instanceof Error ? caught.message : "콘티 저장에 실패했습니다.");
        return false;
      }
    })();
    pendingSaveRef.current = task;
    try { return await task; }
    finally { pendingSaveRef.current = null; }
  }, [runId]);

  useEffect(() => { flushRef.current = flushSave; }, [flushSave]);

  const updateSceneFields = useCallback((sceneId: string, fields: Partial<Record<ContiEditableSceneField, string | number | null>>) => {
    const scene = documentRef.current?.scenes.find((item) => item.id === sceneId);
    if (!scene || Object.entries(fields).every(([field, value]) => scene[field as ContiEditableSceneField] === value)) return;
    const queued = scenePatchesRef.current.get(sceneId)?.fields ?? {};
    if (Object.keys(fields).some((field) => !Object.hasOwn(queued, field))) pushHistory();
    const current = documentRef.current;
    if (!current) return;
    const next = { ...current, scenes: current.scenes.map((item) => item.id === sceneId ? {
      ...item, ...fields,
      field_sources: {
        ...item.field_sources, ...Object.fromEntries(Object.keys(fields).map((key) => [key, "user"])),
        ...("minutes" in fields ? { minutes_with: undefined } : {}),
      },
    } as ContiSceneRow : item) };
    documentRef.current = next; setDocument(next);
    queueScenePatch(sceneId, { fields }); scheduleSave();
  }, [pushHistory, queueScenePatch, scheduleSave]);

  const updateSceneGroup = useCallback((sceneId: string, groupId: string | null) => {
    const scene = documentRef.current?.scenes.find((item) => item.id === sceneId);
    if (!scene || scene.group_id === groupId) return;
    pushHistory();
    setDocument((current) => {
      if (!current) return current;
      const next = { ...current, scenes: current.scenes.map((item) => item.id === sceneId ? { ...item, group_id: groupId } : item) };
      documentRef.current = next;
      return next;
    });
    queueScenePatch(sceneId, { group_id: groupId });
    scheduleSave();
  }, [pushHistory, queueScenePatch, scheduleSave]);

  const updateSceneShootDay = useCallback((sceneId: string, dayId: string | null) => {
    const current = documentRef.current;
    const scene = current?.scenes.find((item) => item.id === sceneId);
    if (!current || !scene || scene.shoot_day_id === dayId) return;
    pushHistory();
    const next = { ...current, scenes: current.scenes.map((item) => item.id === sceneId ? { ...item, shoot_day_id: dayId } : item) };
    documentRef.current = next; setDocument(next);
    queueScenePatch(sceneId, { shoot_day_id: dayId });
    scheduleSave();
  }, [pushHistory, queueScenePatch, scheduleSave]);

  const updateSceneMedia = useCallback((sceneId: string, media: ContiMedia) => {
    const scene = documentRef.current?.scenes.find((item) => item.id === sceneId);
    if (!scene || scene.media === media) return;
    pushHistory();
    setDocument((current) => {
      if (!current) return current;
      const next = { ...current, scenes: current.scenes.map((item) => item.id === sceneId ? { ...item, media } : item) };
      documentRef.current = next;
      return next;
    });
    queueScenePatch(sceneId, { media });
    scheduleSave();
  }, [pushHistory, queueScenePatch, scheduleSave]);

  const updateSceneShotType = useCallback((sceneId: string, shotType: ContiShotType | null) => {
    const scene = documentRef.current?.scenes.find((item) => item.id === sceneId);
    if (!scene || scene.shot_type === shotType) return;
    pushHistory();
    setDocument((current) => {
      if (!current) return current;
      const next = { ...current, scenes: current.scenes.map((item) => item.id === sceneId ? { ...item, shot_type: shotType } : item) };
      documentRef.current = next;
      return next;
    });
    queueScenePatch(sceneId, { shot_type: shotType });
    scheduleSave();
  }, [pushHistory, queueScenePatch, scheduleSave]);

  const toggleSceneComplete = useCallback((sceneId: string) => {
    const scene = documentRef.current?.scenes.find((item) => item.id === sceneId);
    if (!scene) return;
    pushHistory();
    setDocument((current) => {
      if (!current) return current;
      const next = { ...current, scenes: current.scenes.map((item) => item.id === sceneId ? { ...item, completed: !item.completed } : item) };
      documentRef.current = next; return next;
    });
    queueScenePatch(sceneId, { completed: !scene.completed }); scheduleSave();
  }, [pushHistory, queueScenePatch, scheduleSave]);

  const reorderScenes = useCallback((activeId: string, overId: string) => {
    const current = documentRef.current;
    if (!current || activeId === overId) return;
    const fromIndex = current.scenes.findIndex((scene) => scene.id === activeId);
    const toIndex = current.scenes.findIndex((scene) => scene.id === overId);
    if (fromIndex < 0 || toIndex < 0) return;
    pushHistory();
    const scenes = [...current.scenes];
    const [moved] = scenes.splice(fromIndex, 1);
    scenes.splice(toIndex, 0, moved);
    const next = { ...current, scenes: scenes.map((scene, sort) => ({ ...scene, sort })) };
    setDocument(next); documentRef.current = next; orderDirtyRef.current = true; scheduleSave();
  }, [pushHistory, scheduleSave]);

  const updateStudioState = useCallback((updater: (state: ContiStudioState) => ContiStudioState) => {
    pushHistory();
    setDocument((current) => {
      if (!current) return current;
      const next = { ...current, studioState: normalizeContiStudioState(updater(current.studioState)) };
      documentRef.current = next; return next;
    });
    studioDirtyRef.current = true; scheduleSave();
  }, [pushHistory, scheduleSave]);

  const toggleChecklistItem = useCallback((itemId: string) => updateStudioState((state) => ({
    ...state,
    checklistCompleted: { ...state.checklistCompleted, [itemId]: !state.checklistCompleted[itemId] },
  })), [updateStudioState]);

  const setChecklistAssignee = useCallback((itemId: string, value: string) => updateStudioState((state) => ({
    ...state,
    checklistAssignees: { ...state.checklistAssignees, [itemId]: value },
  })), [updateStudioState]);

  const setScheduleStartTime = useCallback((value: string) => updateStudioState((state) => ({
    ...state,
    scheduleStartTime: value || undefined,
    scheduleSegments: state.scheduleSegments.map((segment, index) => index === 0 ? { ...segment, startTime: value || undefined } : segment),
  })), [updateStudioState]);
  const setFieldCardSize = useCallback((value: ContiFieldCardSize) => updateStudioState((state) => ({ ...state, fieldCardSize: value })), [updateStudioState]);
  const setSceneCameraAngle = useCallback((sceneId: string, cameraAngle: string) => updateStudioState((state) => ({
    ...state,
    sceneMeta: { ...state.sceneMeta, [sceneId]: { ...state.sceneMeta[sceneId], cameraAngle } },
  })), [updateStudioState]);
  const updateTimelineOverride = useCallback((rowId: string, patch: { date?: string | null; startTime?: string | null; endTime?: string | null }) => updateStudioState((state) => ({
    ...state,
    timelineOverrides: {
      ...state.timelineOverrides,
      [rowId]: { ...(state.timelineOverrides[rowId] ?? {}), ...patch },
    },
  })), [updateStudioState]);

  const updateDoctors = useCallback((doctors: ContiDoctor[]) => {
    setDocument((current) => {
      if (!current) return current;
      const next = { ...current, run: { ...current.run, doctors, doctor_count: doctors.length } };
      documentRef.current = next;
      return next;
    });
    runDirtyRef.current = true;
    scheduleSave();
  }, [scheduleSave]);

  const toggleTimelineItem = useCallback((rowId: string) => updateStudioState((state) => ({
    ...state,
    timelineCompleted: { ...state.timelineCompleted, [rowId]: !state.timelineCompleted[rowId] },
  })), [updateStudioState]);

  const reorderTimeline = useCallback((activeId: string, overId: string) => {
    const rows = deriveContiSchedule(documentRef.current?.scenes ?? [], {
      doctors: documentRef.current?.run.doctors ?? [],
      studioState: documentRef.current?.studioState,
    });
    const active = rows.find((row) => row.rowId === activeId);
    const over = rows.find((row) => row.rowId === overId);
    if (!active || !over || active.locked || over.locked || activeId === overId) return;
    const order = rows.map((row) => row.rowId);
    const from = order.indexOf(activeId); const to = order.indexOf(overId);
    const [moved] = order.splice(from, 1); order.splice(to, 0, moved);
    updateStudioState((state) => ({ ...state, timelineOrder: order }));
  }, [updateStudioState]);

  const addChecklistItem = useCallback((label: string) => {
    const clean = label.trim();
    if (!clean) return;
    updateStudioState((state) => ({ ...state, extraChecklistItems: [...state.extraChecklistItems, { id: `manual-${crypto.randomUUID()}`, label: clean }] }));
  }, [updateStudioState]);

  const addScene = useCallback(async (suggested?: ContiSceneRecommendation) => {
    if (!runId || !documentRef.current) return false;
    setSaveStatus("saving");
    try {
      const scenes = documentRef.current.scenes;
      const response = await fetch("/api/conti/scenes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runId, groupId: scenes.at(-1)?.group_id ?? null, ...(suggested ? { scene: suggested } : {}) }) });
      const body = await response.json();
      if (!response.ok || !body.ok) throw new Error(body.error ?? "장면 추가에 실패했습니다.");
      const insertedScene = {
        ...body.scene,
        ...(suggested && body.scene.media === undefined ? { media: suggested.media } : {}),
        ...(suggested && body.scene.repeat_scope === undefined ? { repeat_scope: "once" as const } : {}),
        completed: false,
        preparation_text: body.scene.preparation_text ?? suggested?.preparationText ?? "",
      };
      if (insertedScene.updated_at) sceneVersionsRef.current.set(insertedScene.id, insertedScene.updated_at);
      const nextScenes = [...documentRef.current.scenes, insertedScene];
      if (suggested?.openingOrder !== undefined) {
        const openingOrder = new Map([["단체사진", 0], ["단체 하모니컷", 1], ["인포데스크 하모니컷", 2]]);
        nextScenes.sort((left, right) => {
          const leftOrder = openingOrder.get(left.name);
          const rightOrder = openingOrder.get(right.name);
          if (leftOrder !== undefined || rightOrder !== undefined) return (leftOrder ?? 99) - (rightOrder ?? 99);
          return left.sort - right.sort;
        });
      }
      const next = { ...documentRef.current, scenes: nextScenes.map((scene, sort) => ({ ...scene, sort })) };
      setDocument(next); documentRef.current = next; setSaveStatus("saved"); setLastSavedAt(new Date());
      // 추천 장면 여러 개를 연속으로 추가하는 동안 900ms 타이머가 먼저 실행되면,
      // 아직 추가 중인 장면 목록과 마지막 목록의 reorder 요청이 서로 경합한다.
      // 고정 시작 장면은 배치 추가가 끝난 뒤 ContiSceneAddDialog가 flushSave를 한 번만 호출한다.
      if (suggested?.openingOrder !== undefined) {
        orderDirtyRef.current = true;
        mutationVersionRef.current += 1;
        setSaveStatus("dirty");
      }
      return true;
    } catch (caught) { setError(caught instanceof Error ? caught.message : "장면 추가에 실패했습니다."); setSaveStatus("failed"); return false; }
  }, [runId]);

  const duplicateScene = useCallback(async (sceneId: string) => {
    if (!documentRef.current) return false;
    setSaveStatus("saving");
    try {
      const response = await fetch(`/api/conti/scenes/${sceneId}/duplicate`, { method: "POST" });
      const body = await response.json();
      if (!response.ok || !body.ok) throw new Error(body.error ?? "장면 복제에 실패했습니다.");
      if (body.scene.updated_at) sceneVersionsRef.current.set(body.scene.id, body.scene.updated_at);
      const current = documentRef.current;
      const sourceIndex = current.scenes.findIndex((scene) => scene.id === sceneId);
      const scenes = [...current.scenes];
      scenes.splice(sourceIndex + 1, 0, { ...body.scene, completed: false, preparation_text: body.scene.preparation_text ?? "" });
      const next = { ...current, scenes: scenes.map((scene, sort) => ({ ...scene, sort })) };
      setDocument(next); documentRef.current = next; orderDirtyRef.current = true; scheduleSave();
      return true;
    } catch (caught) { setError(caught instanceof Error ? caught.message : "장면 복제에 실패했습니다."); setSaveStatus("failed"); return false; }
  }, [scheduleSave]);

  const deleteScene = useCallback(async (sceneId: string) => {
    if (!await flushSave()) return false;
    setSaveStatus("saving");
    try {
      const response = await fetch(`/api/conti/scenes/${sceneId}`, {
        method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUpdatedAt: sceneVersionsRef.current.get(sceneId) }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.ok) throw new Error(body.error ?? "장면 삭제에 실패했습니다.");
      const current = documentRef.current;
      if (!current) return false;
      sceneVersionsRef.current.delete(sceneId);
      scenePatchesRef.current.delete(sceneId);
      const next = { ...current, scenes: current.scenes.filter((scene) => scene.id !== sceneId).map((scene, sort) => ({ ...scene, sort })) };
      setDocument(next); documentRef.current = next;
      orderDirtyRef.current = next.scenes.length > 0;
      scheduleSave();
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "장면 삭제에 실패했습니다.");
      setSaveStatus("failed");
      return false;
    }
  }, [flushSave, scheduleSave]);

  const reviewHospitalEdit = useCallback(async (sceneId: string, through: string) => {
    try {
      const response = await fetch(`/api/conti/scenes/${sceneId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reviewHospitalThrough: through }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.ok) throw new Error(body.error ?? "병원 수정 확인을 저장하지 못했습니다.");
      const current = documentRef.current;
      if (!current) return;
      const next = { ...current, scenes: current.scenes.map((scene) => scene.id === sceneId && scene.hospital_edit?.through === through ? { ...scene, hospital_edit: undefined } : scene) };
      documentRef.current = next; setDocument(next);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "병원 수정 확인을 저장하지 못했습니다.");
    }
  }, []);

  const applyHistory = useCallback((target: HistorySnapshot) => {
    const current = documentRef.current;
    if (!current) return;
    const oldById = new Map(current.scenes.map((scene) => [scene.id, scene]));
    const fields: ContiEditableSceneField[] = ["name", "space_text", "minutes", "fixed_time_text", "keyword", "description", "people_text", "patient_role_text", "preparation_text", "note"];
    const scenes: ContiSceneRow[] = [];
    for (const snapshot of target.scenes) {
      const old = oldById.get(snapshot.id);
      if (!old) continue;
      oldById.delete(snapshot.id);
      const changedFields = Object.fromEntries(fields.filter((key) => old[key] !== snapshot[key]).map((key) => [key, snapshot[key] ?? null]));
      const patch: ScenePatch = {
        ...(snapshot.shoot_day_id !== old.shoot_day_id ? { shoot_day_id: snapshot.shoot_day_id ?? null } : {}),
        ...(Object.keys(changedFields).length ? { fields: changedFields } : {}),
        ...(snapshot.group_id !== old.group_id ? { group_id: snapshot.group_id } : {}),
        ...(snapshot.completed !== old.completed ? { completed: snapshot.completed } : {}),
        ...(snapshot.media !== old.media ? { media: snapshot.media ?? "photo" } : {}),
        ...(snapshot.shot_type !== old.shot_type ? { shot_type: snapshot.shot_type ?? null } : {}),
      };
      scenes.push({ ...snapshot, updated_at: old.updated_at, hospital_edit: old.hospital_edit, delete_requested: old.delete_requested });
      if (Object.keys(patch).length) queueScenePatch(snapshot.id, patch);
    }
    scenes.push(...oldById.values());
    const next = { ...current, scenes: scenes.map((scene, sort) => ({ ...scene, sort })), studioState: structuredClone(target.studioState) };
    setDocument(next); documentRef.current = next;
    orderDirtyRef.current ||= scenes.some((scene, index) => scene.id !== current.scenes[index]?.id);
    studioDirtyRef.current ||= JSON.stringify(next.studioState) !== JSON.stringify(current.studioState);
    scheduleSave();
  }, [queueScenePatch, scheduleSave]);

  const undo = useCallback(() => {
    const current = documentRef.current; const target = undoRef.current.pop();
    if (!current || !target) return;
    redoRef.current.push(cloneHistorySnapshot(current)); applyHistory(target); setHistoryRevision((value) => value + 1);
  }, [applyHistory]);
  const redo = useCallback(() => {
    const current = documentRef.current; const target = redoRef.current.pop();
    if (!current || !target) return;
    undoRef.current.push(cloneHistorySnapshot(current)); applyHistory(target); setHistoryRevision((value) => value + 1);
  }, [applyHistory]);

  const linkCanonicalConti = useCallback(async (hospitalId?: string, workflowRunId?: string) => {
    if (!runId || !documentRef.current) return false;
    const response = await fetch(`/api/conti/runs/${runId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ hospitalId: hospitalId ?? documentRef.current.run.hospital_id, workflowRunId: workflowRunId ?? documentRef.current.run.workflow_run_id }) });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.ok) { setError(body.error ?? "고객 연결에 실패했습니다."); setSaveStatus("failed"); return false; }
    const verified = await readDocument(runId);
    sceneVersionsRef.current = new Map(verified.scenes.flatMap(({ id, updated_at }) => updated_at ? [[id, updated_at]] : []));
    setDocument(verified); documentRef.current = verified; setSaveStatus("saved"); setLastSavedAt(new Date()); return true;
  }, [runId]);

  const checklist = useMemo(() => document ? deriveContiChecklist(document.scenes, document.studioState) : [], [document]);
  const schedule = useMemo(() => document ? deriveContiSchedule(document.scenes, { doctors: document.run.doctors ?? [], studioState: document.studioState }) : [], [document]);

  return {
    document, loading, error, saveStatus, lastSavedAt, checklist, schedule, sharing, refreshShareStatus,
    canUndo: historyRevision >= 0 && undoRef.current.length > 0,
    canRedo: historyRevision >= 0 && redoRef.current.length > 0,
    reload: load, refreshSharedChanges, flushSave, updateSceneFields, updateSceneGroup, updateSceneShootDay, updateSceneMedia, updateSceneShotType, toggleSceneComplete, reorderScenes,
    toggleChecklistItem, setChecklistAssignee, addChecklistItem, setScheduleStartTime, setFieldCardSize, setSceneCameraAngle,
    updateTimelineOverride, updateDoctors, toggleTimelineItem, reorderTimeline, updateStudioState,
    addScene, duplicateScene, deleteScene, reviewHospitalEdit, undo, redo, linkCanonicalConti,
    hasSceneConflict: error === CONTI_SCENE_CONFLICT,
  };
}

export type ContiStudioController = ReturnType<typeof useContiStudio>;
