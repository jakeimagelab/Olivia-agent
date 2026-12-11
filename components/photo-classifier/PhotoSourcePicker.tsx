"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { normalizeRemoteNasRelativePath } from "@/lib/remote-nas/path";
import { BRIDGE_LOCAL_WORKER_ID } from "@/lib/photo-bridge/rawCopyPayload";
import { BRIDGE_RAW_STORAGE_ROOT } from "@/lib/selectMatch/bridgeRawCopyTypes";
import { createPersonSelectRemoteDataSource, createRemoteWorkerNasDataSource, remoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";
import styles from "./PhotoSourcePicker.module.css";

const RemoteNasBrowser = dynamic(
  () => import("@/components/remote-nas/RemoteNasBrowser"),
  {
    ssr: false,
    loading: () => <div className={styles.loading}>원격 NAS를 준비하고 있어요…</div>,
  },
);

export default function PhotoSourcePicker({
  onCancel,
  onSelectRemote,
  targetWorker,
  sourceScope = "photo",
  rootLabel,
  purpose,
  folderHint,
  initialPath: startPath,
  onWorkerChange,
}: {
  onCancel: () => void;
  onSelectRemote: (selection: RemoteNasSelection) => void;
  targetWorker?: string;
  /** 개인별 사진 셀렉은 기존 사진 작업과 분리된 다중 허용 루트를 쓴다. */
  sourceScope?: "photo" | "person-select" | "raw-search";
  /** 같은 다중 루트 선택기를 작업 문맥에 맞는 이름으로 표시한다. */
  rootLabel?: string;
  purpose?: "raw-match" | "xmp-rating" | "nas-link" | "file-destination";
  folderHint?: string;
  initialPath?: string;
  onWorkerChange?: (workerId?: string) => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => { dialog.current?.focus({ preventScroll: true }); }, []);
  const isMacBook = targetWorker === BRIDGE_LOCAL_WORKER_ID;
  const scopedPicker = Boolean(purpose);
  const dataSource = useMemo(() => {
    if (sourceScope === "raw-search") return createRemoteWorkerNasDataSource({ targetWorker, rootName: BRIDGE_RAW_STORAGE_ROOT, rawSearchFolders: true });
    if (scopedPicker || sourceScope === "person-select") return createPersonSelectRemoteDataSource({ targetWorker });
    return targetWorker ? createRemoteWorkerNasDataSource({ targetWorker }) : remoteWorkerNasDataSource;
  }, [scopedPicker, sourceScope, targetWorker]);
  const storageKey = sourceScope === "raw-search"
    ? `olivia-last-raw-search:${targetWorker ?? "studio"}`
    : `olivia-last-photo-folder:${purpose}`;
  const initialPath = useMemo(() => {
    try {
      return normalizeRemoteNasRelativePath(startPath ?? (purpose ? localStorage.getItem(storageKey) ?? "" : ""));
    } catch {
      return "";
    }
  }, [purpose, startPath, storageKey]);
  const rememberPath = useCallback((path: string) => {
    try {
      localStorage.setItem(storageKey, path);
    } catch {
      // 폴더 선택은 저장소 권한과 독립적으로 동작한다.
    }
  }, [storageKey]);

  const workerLabel = isMacBook ? "MacBook Pro" : "Mac Studio";
  const title = purpose === "raw-match" ? "RAW 폴더 선택" : purpose === "nas-link" ? "같은 NAS 폴더 찾기"
    : purpose === "file-destination" ? "대상 폴더 선택" : "작업 폴더 선택";
  const picker = (
    <div
      ref={dialog}
      tabIndex={-1}
      className={`${styles.overlay} ${scopedPicker ? styles.scopedOverlay : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label={scopedPicker ? title : `${workerLabel} 작업 폴더 선택`}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.key !== "Escape" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      <RemoteNasBrowser
        key={sourceScope === "raw-search" ? targetWorker ?? "studio" : undefined}
        dataSource={dataSource}
        initialPath={initialPath}
        rootLabel={rootLabel ?? (sourceScope === "person-select" ? "사진 가져오기 폴더" : isMacBook ? "MacBook Pro" : undefined)}
        folderPickerTitle={scopedPicker ? title : undefined}
        folderPickerHint={folderHint}
        onFolderOpened={scopedPicker ? rememberPath : undefined}
        workerLabel={workerLabel}
        locationControl={onWorkerChange ? <select aria-label="RAW 찾을 워커" value={targetWorker ?? ""}
          onChange={(event) => onWorkerChange(event.target.value || undefined)}>
          <option value="">Mac Studio</option>
          <option value={BRIDGE_LOCAL_WORKER_ID}>이 Mac</option>
        </select> : undefined}
        foldersOnly
        onCancel={onCancel}
        onSelect={(_path, selection) => onSelectRemote(selection)}
      />
    </div>
  );
  return scopedPicker && typeof document !== "undefined" ? createPortal(picker, document.body) : picker;
}
