"use client";

import { useDesktopAppLauncher } from "@/components/olivia-os/useDesktopAppLauncher";
import { useDesktopWindowMode } from "@/lib/desktopWindowContext";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import { reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import { useEffect, useRef, useState } from "react";
import { BridgeGallerySelectionDialog, BridgePersonSelectionDialog } from "@/components/olivia-bridge/OliviaBridgeDialogs";
import { useOliviaBridgeCustomerSelectionImport } from "@/components/olivia-bridge/useOliviaBridgeCustomerSelectionImport";
import { useOliviaBridgePersonSelectionImport } from "@/components/olivia-bridge/useOliviaBridgePersonSelectionImport";
import type { BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import { IMPORTED_BRIDGE_SELECTION, type BridgePhotoToolTarget } from "@/lib/photo-bridge/photoToolLink";
import { normalizeBridgeSelectionPath, type BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import { listStandaloneLocalJpgs, listStandaloneNasJpgs } from "@/lib/photo-bridge/standalonePhotoSources";
import { REMOTE_NAS_ROOT_NAME } from "@/lib/remote-nas/types";
import styles from "./PhotoWorkspace.module.css";
import { PhotoToolButton } from "./PhotoToolTheme";
import { usePhotoToolRunCommand } from "./usePhotoToolRunCommand";

type Source = { name: string; path: string; size: () => Promise<number> };

export default function StandaloneBridgeCustomerImport({ target, whole, chat, allowNewFolder }: {
  target: BridgePhotoToolTarget; whole: boolean; chat?: BridgeChatTaskHandoff; allowNewFolder?: boolean;
}) {
  const [sources, setSources] = useState<Source[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const read = async () => {
      const selected = whole ? undefined : new Set(target.row?.selected_files ?? []);
      if (target.root) {
        const entries = await listStandaloneLocalJpgs(target.root, selected ? [...selected] : undefined);
        return entries.map(({ path, name, handle }) => ({ path, name, size: async () => (await handle.getFile()).size }));
      }
      if (!target.nasPath) throw new Error("사진을 읽을 수 있는 폴더를 연결해 주세요.");
      const entries = await listStandaloneNasJpgs(target.nasPath, controller.signal);
      return entries.filter(({ path }) => !selected || selected.has(normalizeBridgeSelectionPath(path)))
        .map(({ path, name, size }) => ({ path, name, size: async () => size }));
    };
    void read().then((files) => {
      if (!controller.signal.aborted) setSources(files);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        const message = cause instanceof Error ? cause.message : "작업 폴더의 JPG를 읽지 못했습니다.";
        setError(message);
        reportBridgeChatJob(chat, "error", message);
      }
    });
    return () => controller.abort();
  }, [chat, target, whole]);

  if (error || !sources) return <div className={styles.workspaceLoading}>
    <PhotoToolButton variant="primary" disabledReason={error || "비교할 JPG 목록을 읽는 중입니다."}>고객 선택 불러오기</PhotoToolButton>
  </div>;
  return <CustomerImport target={target} sources={sources} chat={chat} allowNewFolder={allowNewFolder} />;
}

function CustomerImport({ target, sources, chat, allowNewFolder }: {
  target: BridgePhotoToolTarget; sources: Source[]; chat?: BridgeChatTaskHandoff; allowNewFolder?: boolean;
}) {
  const activeTask = useRef(chat);
  const launch = useDesktopAppLauncher();
  const desktop = useDesktopWindowMode();
  const workspaceRef = useRef<HTMLDivElement>(null);
  const [feedback, setFeedback] = useState("");
  const [saving, setSaving] = useState(false);
  const ids = useRef(new Set(target.row?.selection_state.manual ?? []));
  const [photos] = useState<BridgeJpgFile[]>(() => sources.map(({ name, path }) => ({
    id: normalizeBridgeSelectionPath(path), name, relativePath: path, relativeDirectory: path.split("/").slice(0, -1).join("/"),
    extension: name.split(".").at(-1) ?? "jpg", size: 0, lastModified: 0,
  })));
  const remote = target.nasPath ? { path: target.nasPath, displayPath: target.row?.local_label ?? target.nasPath, rootName: REMOTE_NAS_ROOT_NAME } : null;
  const folderName = target.row?.local_label ?? target.localPath ?? target.nasPath ?? "";

  const apply = async (chosen: ReadonlySet<string>, replace: boolean) => {
    if (!chosen.size) return;
    setSaving(true);
    setFeedback("");
    try {
      const url = `/api/bridge/selections?folderKey=${encodeURIComponent(target.folderKey)}`;
      const { selection: latest } = await (await fetch(url, { cache: "no-store" })).json() as { selection?: BridgeSelectionRow | null };
      const base = latest ?? ((chat || allowNewFolder) && !target.row?.id ? target.row : null);
      if (!base || target.row?.id && base.id !== target.row.id) throw new Error("Bridge 폴더의 셀렉을 먼저 저장해 주세요.");
      const excluded = new Set(base.excluded);
      const additions = sources.filter(({ path }) => {
        const key = normalizeBridgeSelectionPath(path);
        return chosen.has(key) && !excluded.has(key);
      });
      if (!additions.length) throw new Error("추가할 수 있는 사진이 없습니다. 제외한 사진과 파일명을 확인해 주세요.");
      const sizes = await Promise.all(additions.map(async ({ path, size }) => [normalizeBridgeSelectionPath(path), await size()] as const));
      const added = sizes.map(([path]) => path);
      const previous = replace ? [] : base.selection_state.manual;
      const previousFiles = replace ? [] : base.selected_files;
      const { folder_key, id, ...fields } = base;
      const updatedAt = new Date(Math.max(Date.now(), (Date.parse(base.updated_at) || 0) + 1)).toISOString();
      const body = {
        ...fields, source: base.source === "adobe" ? "both" : base.source,
        selected_files: [...new Set([...previousFiles, ...added])],
        selection_state: {
          ...base.selection_state,
          criteria: { rating: null, color: null, view: "all" },
          manual: [...new Set([...previous, ...added])],
          removed: base.selection_state.removed.filter((path) => !chosen.has(path)),
          selectedSizes: { ...(replace ? {} : base.selection_state.selectedSizes), ...Object.fromEntries(sizes) },
        },
        updated_at: updatedAt,
      };
      const response = await fetch(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const payload = await response.json() as { selection?: BridgeSelectionRow; error?: string };
      if (!response.ok || !payload.selection || id && payload.selection.id !== id || payload.selection.folder_key !== folder_key
        || Date.parse(payload.selection.updated_at) !== Date.parse(updatedAt)) throw new Error(payload.error ?? "셀렉이 바뀌었습니다. 다시 불러와 주세요.");
      ids.current = new Set(payload.selection.selection_state.manual);
      window.dispatchEvent(new CustomEvent(IMPORTED_BRIDGE_SELECTION, { detail: payload.selection }));
      const message = `${added.length.toLocaleString("ko-KR")}장을 Bridge 셀렉에 반영했습니다.`;
      setFeedback(message);
      reportBridgeChatJob(activeTask.current, "done", message, added.length, added.length);
      activeTask.current = undefined;
      if (chat && target.nasPath && !target.localPath) {
        const href = `/olivia-bridge?${new URLSearchParams({ remoteFolder: target.nasPath })}`;
        if (desktop) launch(href);
        else location.assign(href);
      } else if (chat && desktop) launch("/olivia-bridge");
    } catch (error) {
      const message = error instanceof Error ? error.message : "고객 선택을 저장하지 못했습니다.";
      setFeedback(message);
      reportBridgeChatJob(activeTask.current, "error", message);
    } finally {
      setSaving(false);
    }
  };

  const galleries = useOliviaBridgeCustomerSelectionImport({
    hasActiveFolder: true, scanStatus: "ready", jpgs: photos, folderPath: target.folderKey,
    activeFolderName: folderName, remoteFolder: remote, workspaceRef,
  });
  const people = useOliviaBridgePersonSelectionImport({
    hasActiveFolder: true, scanStatus: "ready", jpgs: photos, manualSelectedIdsRef: ids, workspaceRef,
    setSelectedJpgNames: (names) => {
      const files = new Set(names.map((name) => name.normalize("NFC")));
      const matching = photos.filter((photo) => files.has(photo.name.normalize("NFC")));
      const counts = new Map<string, number>();
      for (const photo of matching) {
        const key = photo.name.normalize("NFC");
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      void apply(new Set(matching.filter((photo) => counts.get(photo.name.normalize("NFC")) === 1).map(({ id }) => id)), true);
    },
  });

  const autoOpened = useRef(false);
  useEffect(() => {
    if (!chat || autoOpened.current) return;
    autoOpened.current = true;
    galleries.openGallerySelectImport();
  }, [chat, galleries]);
  usePhotoToolRunCommand((task) => {
    if (saving) return "고객 선택을 반영하고 있습니다.";
    activeTask.current = task;
    galleries.openGallerySelectImport();
    reportBridgeChatJob(task, "running", "불러올 고객 셀렉을 선택해 주세요.");
  });

  return <div ref={workspaceRef} tabIndex={-1} className={styles.workspaceLoading}>
    <PhotoToolButton variant="primary" disabledReason={saving ? "고객 선택을 반영하고 있습니다." : null} onClick={galleries.openGallerySelectImport}>셀렉 갤러리 · 공유 프로젝트</PhotoToolButton>
    <PhotoToolButton disabledReason={saving ? "고객 선택을 반영하고 있습니다." : null} onClick={people.openPersonSelectImport}>개인별 사진 셀렉</PhotoToolButton>
    {feedback ? <p role="status">{feedback}</p> : null}
    {galleries.gallerySelectDialogOpen ? <BridgeGallerySelectionDialog
      result={galleries.galleryCustomerResult} loading={galleries.selectGalleriesLoading} error={galleries.gallerySelectError}
      galleries={galleries.selectGalleries} sharedProjects={galleries.sharedSelectProjects} importingId={galleries.gallerySelectImportingId}
      onClose={galleries.closeGallerySelectImport} onChooseAnother={galleries.chooseAnotherGallerySelection}
      onRetry={() => void galleries.loadSelectGalleries()}
      onAddToAdmin={() => {
        if (saving) return;
        void apply(galleries.customerSelectedIds, false);
        galleries.closeGallerySelectImport();
      }}
      onImportGallery={(gallery) => void galleries.importGalleryCustomerSelection(gallery)}
      onImportShared={(project) => void galleries.importSharedProjectSelection(project)}
    /> : null}
    {people.personSelectDialogOpen ? <BridgePersonSelectionDialog
      result={people.personSelectResult} loading={people.personSelectEventsLoading} error={people.personSelectError}
      events={people.personSelectEvents} importingId={people.personSelectImportingId}
      onClose={people.closePersonSelectImport} onChooseAnother={people.chooseAnotherPersonSelect}
      onRetry={() => void people.loadPersonSelectEvents()}
      onImport={(event) => { if (!saving) void people.importPersonSelectEvent(event); }}
    /> : null}
  </div>;
}
