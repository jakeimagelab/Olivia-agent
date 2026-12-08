"use client";

import { useBridgeChatAutostart } from "./useBridgeChatAutostart";
import { reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import dynamic from "next/dynamic";
import { useState } from "react";
import { DesktopWindowRouteProvider } from "@/lib/desktopWindowContext";
import { BRIDGE_NAS_LOCAL_NOTICE, BRIDGE_NAS_RETOUCH_LIMIT, requireMappedBridgeNasPhotos } from "@/lib/photo-bridge/nasFolderLink";
import type { BridgePhotoToolTarget } from "@/lib/photo-bridge/photoToolLink";
import { storePhotoRetouchHandoff } from "@/lib/photo-retouch/handoff";
import { remoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
import styles from "./PhotoWorkspace.module.css";

const Retouching = dynamic(() => import("@/app/(photo-studio)/photo-retouching/page"), { ssr: false });

export default function StandaloneBridgeRetouch({ target, whole, chat }: { target: BridgePhotoToolTarget; whole: boolean; chat?: BridgeChatTaskHandoff }) {
  const [href, setHref] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const start = async () => {
    if (busy) return;
    if (!target.nasPath) {
      reportBridgeChatJob(chat, "error", BRIDGE_NAS_LOCAL_NOTICE);
      return;
    }
    setError("");
    setBusy(true);
    try {
      const selectedPaths = whole ? [] : target.row?.selected_files ?? [];
      if (!whole && !selectedPaths.length) throw new Error("먼저 보정할 사진을 골라 주세요.");
      if (selectedPaths.length > BRIDGE_NAS_RETOUCH_LIMIT) throw new Error(`한 번에 ${BRIDGE_NAS_RETOUCH_LIMIT.toLocaleString("ko-KR")}장까지 보정에 보낼 수 있습니다.`);
      const mapped = target.localPath && selectedPaths.length ? requireMappedBridgeNasPhotos(
        await remoteWorkerNasDataSource.lookupBridgeFolder({ mode: "map", basePath: target.nasPath, childNames: [], photoPaths: selectedPaths }),
      ) : null;
      const handoff = storePhotoRetouchHandoff(sessionStorage, {
        sourcePath: mapped?.selection.path ?? target.nasPath,
        selectedFileNames: mapped?.photoPaths ?? selectedPaths,
        exactSelection: !whole,
      });
      setHref(`/photo-retouching?tab=match&handoff=${encodeURIComponent(handoff)}`);
      reportBridgeChatJob(chat, "done", `고른 사진 ${selectedPaths.length.toLocaleString("ko-KR")}장으로 보정 창을 열었습니다.`);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "보정에 사용할 NAS 경로를 확인하지 못했습니다.";
      setError(message);
      reportBridgeChatJob(chat, "error", message);
    } finally {
      setBusy(false);
    }
  };
  useBridgeChatAutostart(chat, true, start);
  if (href) return <DesktopWindowRouteProvider value={{ routeHref: href }}><Retouching /></DesktopWindowRouteProvider>;
  return <div className={styles.workspaceLoading}>
    {target.nasPath ? <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => void start()}>{busy ? "사진 경로 확인 중…" : "사진 보정 열기"}</button> : <p>{BRIDGE_NAS_LOCAL_NOTICE}</p>}
    {error ? <p role="alert">{error}</p> : null}
  </div>;
}
