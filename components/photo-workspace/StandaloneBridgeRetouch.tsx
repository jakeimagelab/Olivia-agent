"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { DesktopWindowRouteProvider } from "@/lib/desktopWindowContext";
import { BRIDGE_NAS_LOCAL_NOTICE, BRIDGE_NAS_RETOUCH_LIMIT, requireMappedBridgeNasPhotos } from "@/lib/photo-bridge/nasFolderLink";
import type { BridgePhotoToolTarget } from "@/lib/photo-bridge/photoToolLink";
import { storePhotoRetouchHandoff } from "@/lib/photo-retouch/handoff";
import { remoteWorkerNasDataSource } from "@/lib/remote-nas/remoteNasDataSource";
import styles from "./PhotoWorkspace.module.css";

const Retouching = dynamic(() => import("@/app/(photo-studio)/photo-retouching/page"), { ssr: false });

export default function StandaloneBridgeRetouch({ target, whole }: { target: BridgePhotoToolTarget; whole: boolean }) {
  const [href, setHref] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const start = async () => {
    if (!target.nasPath || busy) return;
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
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "보정에 사용할 NAS 경로를 확인하지 못했습니다.");
    } finally {
      setBusy(false);
    }
  };
  if (href) return <DesktopWindowRouteProvider value={{ routeHref: href }}><Retouching /></DesktopWindowRouteProvider>;
  return <div className={styles.workspaceLoading}>
    {target.nasPath ? <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => void start()}>{busy ? "사진 경로 확인 중…" : "사진 보정 열기"}</button> : <p>{BRIDGE_NAS_LOCAL_NOTICE}</p>}
    {error ? <p role="alert">{error}</p> : null}
  </div>;
}
