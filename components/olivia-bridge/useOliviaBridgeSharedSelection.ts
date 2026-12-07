"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { IMPORTED_BRIDGE_SELECTION } from "@/lib/photo-bridge/photoToolLink";
import {
  mergeBridgeSelectionScope,
  type BridgeSelectionRow,
  type BridgeSelectionSnapshot,
  type bridgeSelectionPaths,
} from "@/lib/photo-bridge/sharedSelection";

type Draft = Omit<BridgeSelectionSnapshot, "updated_at">;
type Cached = { snapshot: BridgeSelectionSnapshot; pending: boolean };
type Session = {
  key: string;
  previous: BridgeSelectionSnapshot | null;
  baseline: string | null;
  ready: Promise<void>;
  restored: boolean;
};
const CACHE_PREFIX = "olivia-bridge:selection-v1:";
const SAVE_DELAY = 2000;
const pending = new Map<string, { snapshot: BridgeSelectionSnapshot; timer: ReturnType<typeof setTimeout> }>();

function selectionUrl(key: string) {
  return `/api/bridge/selections?folderKey=${encodeURIComponent(key)}`;
}

function readLocal(key: string): Cached | null {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE_PREFIX + key) ?? "null") as Cached | null;
    return cached?.snapshot.folder_key === key ? cached : null;
  } catch {
    return null;
  }
}

function writeLocal(snapshot: BridgeSelectionSnapshot, pendingWrite: boolean) {
  try {
    localStorage.setItem(CACHE_PREFIX + snapshot.folder_key, JSON.stringify({ snapshot, pending: pendingWrite }));
    return true;
  } catch {
    // The existing per-folder marks cache is independent of this snapshot.
    return false;
  }
}

function manualVersion(draft: Draft) {
  const { manual, removed, oliviaRatings, ratingEdits, oliviaColors, criteria } = draft.selection_state;
  return JSON.stringify([draft.source, draft.excluded, manual, removed, oliviaRatings, ratingEdits, oliviaColors, criteria]);
}

async function upload(snapshot: BridgeSelectionSnapshot): Promise<BridgeSelectionRow | null> {
  const { folder_key: key, ...body } = snapshot as BridgeSelectionSnapshot & { id?: string };
  delete body.id;
  const queued = pending.get(key);
  if (queued?.snapshot.updated_at === snapshot.updated_at) {
    clearTimeout(queued.timer);
    pending.delete(key);
  }
  try {
    const response = await fetch(selectionUrl(key), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const { selection } = await response.json() as { selection: BridgeSelectionRow | null };
    const local = readLocal(key);
    if (selection && (!local || Date.parse(selection.updated_at) >= Date.parse(local.snapshot.updated_at))) writeLocal(selection, false);
    return selection && Date.parse(selection.updated_at) === Date.parse(snapshot.updated_at) ? selection : null;
  } catch {
    return null;
  }
}

export async function flushBridgeSelectionWrites(folderKey: string) {
  const local = readLocal(folderKey);
  return local?.pending ? Boolean(await upload(local.snapshot)) : true;
}

function scheduleUpload(snapshot: BridgeSelectionSnapshot, onSaved: (row: BridgeSelectionRow) => void) {
  const key = snapshot.folder_key;
  clearTimeout(pending.get(key)?.timer);
  const timer = setTimeout(() => {
    void upload(snapshot).then((row) => { if (row) onSaved(row); });
  }, SAVE_DELAY);
  pending.set(key, { snapshot, timer });
}

export function useOliviaBridgeSharedSelection({
  draft, paths, folderSession, localAlias, onRestore, canWrite = true,
}: {
  draft: Draft | null;
  paths: ReturnType<typeof bridgeSelectionPaths>;
  folderSession: string | undefined;
  localAlias: string | undefined;
  canWrite?: boolean;
  onRestore: (snapshot: BridgeSelectionSnapshot) => void;
}) {
  const current = useRef({ draft, paths, localAlias, onRestore, canWrite });
  useEffect(() => { current.current = { draft, paths, localAlias, onRestore, canWrite }; }, [draft, paths, localAlias, onRestore, canWrite]);
  const session = useRef<Session | null>(null);
  const [hydrated, setHydrated] = useState<Session>();
  const [saved, setSaved] = useState<BridgeSelectionRow | null>(null);
  const [lastWrite, setLastWrite] = useState<{ key: string; updatedAt: string; cached: boolean }>();
  const key = draft?.folder_key;

  const accept = useCallback((row: BridgeSelectionRow) => {
    if (session.current?.key === row.folder_key) setSaved(row);
  }, []);

  useEffect(() => {
    const initial = current.current.draft;
    if (!key || !initial || !folderSession) return;
    const controller = new AbortController();
    const initialVersion = manualVersion(initial);
    const active: Session = { key, previous: null, baseline: null, ready: Promise.resolve(), restored: false };
    session.current = active;
    const local = readLocal(key);
    const aliasKey = current.current.localAlias;
    const alias = aliasKey && aliasKey !== key ? readLocal(aliasKey) : null;
    const cached = alias && (!local || Date.parse(alias.snapshot.updated_at) > Date.parse(local.snapshot.updated_at))
      ? { snapshot: { ...alias.snapshot, ...initialLocation(initial) }, pending: true }
      : local;

    active.ready = (async () => {
      let server: BridgeSelectionRow | null = null;
      let reachable = false;
      try {
        const response = await fetch(selectionUrl(key), {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        if (response.ok) {
          server = (await response.json() as { selection: BridgeSelectionRow | null }).selection;
          reachable = true;
        }
      } catch {
        // Until the service reconnects, the most recent local snapshot is the source of truth.
      }
      const latest = current.current.draft;
      if (controller.signal.aborted || !latest || latest.folder_key !== key) return;
      const useLocal = cached && (!server || Date.parse(cached.snapshot.updated_at) > Date.parse(server.updated_at));
      const chosen = useLocal ? cached.snapshot : server;
      active.previous = chosen;
      setLastWrite(chosen ? { key, updatedAt: chosen.updated_at, cached: Boolean(useLocal) } : undefined);
      active.baseline = !reachable && !chosen ? JSON.stringify(latest) : null;
      if (chosen && manualVersion(latest) === initialVersion) current.current.onRestore(chosen);
      if (useLocal && cached.pending) {
        writeLocal(cached.snapshot, true);
        scheduleUpload(cached.snapshot, accept);
      } else if (server) writeLocal(server, false);
      active.restored = true;
      setSaved(server);
      setHydrated(active);
    })();

    return () => {
      controller.abort();
      if (session.current === active) session.current = null;
    };
  }, [accept, folderSession, key]);

  const persist = useCallback(() => {
    const active = session.current;
    const { draft: latest, paths: visible } = current.current;
    if (!active || !latest || latest.folder_key !== active.key || !active.restored || !current.current.canWrite) return null;
    const signature = JSON.stringify(latest);
    if (signature === active.baseline) return active.previous;
    const merged = mergeBridgeSelectionScope(active.previous, latest, visible);
    const lastTime = active.previous ? Date.parse(active.previous.updated_at) : 0;
    const snapshot = { ...merged, updated_at: new Date(Math.max(Date.now(), lastTime + 1)).toISOString() };
    active.baseline = signature;
    active.previous = snapshot;
    const cached = writeLocal(snapshot, true);
    setLastWrite({ key: active.key, updatedAt: snapshot.updated_at, cached });
    scheduleUpload(snapshot, accept);
    return snapshot;
  }, [accept]);

  useEffect(() => { if (hydrated) persist(); }, [canWrite, draft, hydrated, persist]);

  useEffect(() => {
    const retry = () => {
      if (!key) return;
      const local = readLocal(key);
      if (local?.pending) void upload(local.snapshot).then((row) => { if (row) accept(row); });
    };
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [accept, key]);

  useEffect(() => {
    const flush = () => {
      if (!key) return;
      const pendingWrite = readLocal(key);
      if (!pendingWrite?.pending) return;
      const body: Partial<BridgeSelectionRow> = { ...pendingWrite.snapshot };
      delete body.folder_key;
      delete body.id;
      const json = JSON.stringify(body);
      if (new TextEncoder().encode(json).length >= 60_000) return;
      void fetch(selectionUrl(key), {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: json, keepalive: true,
      }).catch(() => undefined);
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [key]);

  useEffect(() => {
    const importSelection = (event: Event) => {
      const row = (event as CustomEvent<BridgeSelectionRow>).detail;
      const active = session.current;
      if (!row || active?.key !== row.folder_key) return;
      if (active.previous && Date.parse(active.previous.updated_at) > Date.parse(row.updated_at)) return;
      active.previous = row;
      writeLocal(row, false);
      current.current.onRestore(row);
      accept(row);
    };
    window.addEventListener(IMPORTED_BRIDGE_SELECTION, importSelection);
    return () => window.removeEventListener(IMPORTED_BRIDGE_SELECTION, importSelection);
  }, [accept]);

  const saveSelectionNow = useCallback(async () => {
    const active = session.current;
    if (!active) return null;
    await active.ready;
    if (session.current !== active) return null;
    const snapshot = persist() ?? active.previous;
    if (!snapshot) return null;
    const row = await upload(snapshot);
    if (row) accept(row);
    return row;
  }, [accept, persist]);

  const selection = saved?.folder_key === key ? saved : null;
  const latestWrite = lastWrite?.key === key ? lastWrite : undefined;
  const savedOnServer = selection && (!latestWrite || Date.parse(selection.updated_at) >= Date.parse(latestWrite.updatedAt));
  const saveStatus = !key ? undefined
    : savedOnServer ? "자동 저장됨"
    : latestWrite?.cached ? "이 기기에 자동 저장됨" : "자동 저장 대기";

  return { selection, saveStatus, saveSelectionNow };
}

function initialLocation({ folder_key, nas_path, local_label, client_id, workflow_run_id }: Draft) {
  return { folder_key, nas_path, local_label, client_id, workflow_run_id };
}
