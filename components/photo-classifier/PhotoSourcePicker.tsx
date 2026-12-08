"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { normalizeRemoteNasRelativePath } from "@/lib/remote-nas/path";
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
  initialPath: startPath,
}: {
  onCancel: () => void;
  onSelectRemote: (selection: RemoteNasSelection) => void;
  targetWorker?: string;
  /** 개인별 사진 셀렉은 기존 사진 작업과 분리된 다중 허용 루트를 쓴다. */
  sourceScope?: "photo" | "person-select";
  /** 같은 다중 루트 선택기를 작업 문맥에 맞는 이름으로 표시한다. */
  rootLabel?: string;
  purpose?: "raw-match" | "xmp-rating" | "nas-link";
  initialPath?: string;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => { dialog.current?.focus({ preventScroll: true }); }, []);
  const isMacBook = targetWorker === "jake-macbookpro-01";
  const scopedPicker = Boolean(purpose);
  const dataSource = useMemo(() => {
    if (scopedPicker || sourceScope === "person-select") return createPersonSelectRemoteDataSource({ targetWorker });
    return targetWorker ? createRemoteWorkerNasDataSource({ targetWorker }) : remoteWorkerNasDataSource;
  }, [scopedPicker, sourceScope, targetWorker]);
  const storageKey = `olivia-last-photo-folder:${purpose}`;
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
  const title = purpose === "raw-match" ? "RAW 폴더 선택" : purpose === "nas-link" ? "같은 NAS 폴더 찾기" : "작업 폴더 선택";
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
        dataSource={dataSource}
        initialPath={initialPath}
        rootLabel={rootLabel ?? (sourceScope === "person-select" ? "사진 가져오기 폴더" : isMacBook ? "MacBook Pro" : undefined)}
        folderPickerTitle={scopedPicker ? title : undefined}
        onFolderOpened={scopedPicker ? rememberPath : undefined}
        workerLabel={workerLabel}
        foldersOnly
        onCancel={onCancel}
        onSelect={(_path, selection) => onSelectRemote(selection)}
      />
    </div>
  );
  return scopedPicker && typeof document !== "undefined" ? createPortal(picker, document.body) : picker;
}
