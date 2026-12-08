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
import { PhotoToolButton } from "./PhotoToolTheme";
import { usePhotoToolRunCommand } from "./usePhotoToolRunCommand";
import styles from "./PhotoWorkspace.module.css";

const Retouching = dynamic(() => import("@/app/(photo-studio)/photo-retouching/page"), { ssr: false });

export default function StandaloneBridgeRetouch({ target, whole, chat }: { target: BridgePhotoToolTarget; whole: boolean; chat?: BridgeChatTaskHandoff }) {
  const [href, setHref] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [checked, setChecked] = useState<{ sourcePath: string; selectedFileNames: string[] }>();
  const count = target.row?.selected_files.length ?? 0;
  const reason = busy ? "사진 경로를 확인하고 있습니다." : !target.nasPath ? BRIDGE_NAS_LOCAL_NOTICE
    : !whole && !count ? "선택된 JPG가 없습니다."
    : !whole && count > BRIDGE_NAS_RETOUCH_LIMIT ? "한 번에 " + BRIDGE_NAS_RETOUCH_LIMIT.toLocaleString("ko-KR") + "장까지 보정에 보낼 수 있습니다." : null;
  const check = async (launch: boolean, command = chat) => {
    if (reason || !target.nasPath) return;
    setError("");
    setBusy(true);
    try {
      const selectedPaths = whole ? [] : target.row?.selected_files ?? [];
      const mapped = target.localPath && selectedPaths.length ? requireMappedBridgeNasPhotos(
        await remoteWorkerNasDataSource.lookupBridgeFolder({ mode: "map", basePath: target.nasPath, childNames: [], photoPaths: selectedPaths }),
      ) : null;
      const preview = {
        sourcePath: mapped?.selection.path ?? target.nasPath,
        selectedFileNames: mapped?.photoPaths ?? selectedPaths,
      };
      setChecked(preview);
      if (!launch) return;
      const handoff = storePhotoRetouchHandoff(sessionStorage, { ...preview, exactSelection: !whole });
      setHref(`/photo-retouching?tab=match&handoff=${encodeURIComponent(handoff)}`);
      reportBridgeChatJob(command, "done", whole ? "폴더 전체를 대상으로 보정 창을 열었습니다." : `고른 사진 ${selectedPaths.length.toLocaleString("ko-KR")}장으로 보정 창을 열었습니다.`);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "보정에 사용할 NAS 경로를 확인하지 못했습니다.";
      setError(message);
      reportBridgeChatJob(command, "error", message);
    } finally {
      setBusy(false);
    }
  };
  const start = (task = chat) => check(true, task);
  useBridgeChatAutostart(chat, !busy, reason ? () => reportBridgeChatJob(chat, "error", reason) : start);
  usePhotoToolRunCommand(async (task) => {
    if (href) {
      reportBridgeChatJob(task, "done", "현재 사진 보정 창이 이미 열려 있습니다.");
      return;
    }
    if (reason) return reason;
    await start(task);
  });
  if (href) return <DesktopWindowRouteProvider value={{ routeHref: href }}><Retouching /></DesktopWindowRouteProvider>;
  return <div className={styles.workspaceLoading}>
    <div className={styles.aiActions}>
      <span role="status">{checked ? checked.sourcePath + " · " + (whole ? "폴더 전체" : checked.selectedFileNames.length.toLocaleString("ko-KR") + "장") : ""}</span>
      <div>
        <PhotoToolButton disabledReason={reason} onClick={() => void check(false)}>미리 확인</PhotoToolButton>
        <PhotoToolButton variant="primary" disabledReason={reason} onClick={() => void start()}>사진 보정 열기</PhotoToolButton>
      </div>
    </div>
    {error ? <p role="alert">{error}</p> : null}
  </div>;
}
