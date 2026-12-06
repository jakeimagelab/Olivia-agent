"use client";

import { useCallback, type Dispatch, type SetStateAction } from "react";

import type { BridgeToolKey } from "@/components/olivia-bridge/OliviaBridgeActionBar";
import type { BridgeSelectedIdsUpdater } from "@/components/olivia-bridge/useOliviaBridgeSelectionState";
import {
  resolveBridgeToolSelection,
  type BridgeJpgFile,
} from "@/lib/photo-bridge/bridgeFiles";
import { projectBridgeSelectedFiles } from "@/lib/photo-bridge/selectionProjection";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";
import type { BridgeRawMatchTargetMode } from "@/lib/photo-bridge/rawMatchDelivery";

export function useOliviaBridgeToolLaunch({
  currentLocalFolder,
  remoteFolder,
  linkedNasFolder,
  allJpgs,
  onOpenLinkedTool,
  scanStatus,
  workerOnline,
  selectedIds,
  selectedIdsRef,
  visibleJpgs,
  setSelectedIds,
  setSelectedJpgFiles,
  setSceneReviewOpen,
  setRawMatchTargetMode,
  setToolKey,
}: {
  currentLocalFolder: FileSystemDirectoryHandle | null;
  remoteFolder: RemoteNasSelection | null;
  linkedNasFolder?: RemoteNasSelection;
  allJpgs: readonly BridgeJpgFile[];
  onOpenLinkedTool: (key: "raw-match" | "classification", photos: BridgeJpgFile[]) => Promise<void>;
  scanStatus: "idle" | "restoring" | "loading" | "ready" | "error";
  workerOnline: boolean | null;
  selectedIds: ReadonlySet<string>;
  selectedIdsRef: { current: Set<string> };
  visibleJpgs: readonly BridgeJpgFile[];
  setSelectedIds: (value: BridgeSelectedIdsUpdater) => void;
  setSelectedJpgFiles: (files: readonly File[]) => void;
  setSceneReviewOpen: Dispatch<SetStateAction<boolean>>;
  setRawMatchTargetMode: Dispatch<SetStateAction<BridgeRawMatchTargetMode>>;
  setToolKey: Dispatch<SetStateAction<BridgeToolKey | undefined>>;
}) {
  const rawMatchWorkerReason = workerOnline === false
    ? "Mac Studio가 꺼져 있어요"
    : workerOnline === null ? "Mac Studio 연결 상태를 확인하고 있어요." : undefined;
  const openTool = useCallback((key: BridgeToolKey) => {
    if (key === "local-file-match") {
      setSceneReviewOpen(false);
      setToolKey(key);
      return;
    }
    if (key === "raw-match" && !currentLocalFolder && rawMatchWorkerReason) return;
    if (!currentLocalFolder && !((remoteFolder || linkedNasFolder) && (key === "classification" || key === "raw-match"))) return;
    const toolSelection = resolveBridgeToolSelection(
      selectedIdsRef.current,
      visibleJpgs.map((photo) => photo.id),
    );
    if (!toolSelection.size) return;
    if (key === "raw-match") {
      setRawMatchTargetMode(selectedIdsRef.current.size ? "active-selection" : "criteria");
    }
    if (linkedNasFolder && (key === "classification" || (key === "raw-match" && !rawMatchWorkerReason))) {
      return onOpenLinkedTool(key, allJpgs.filter((photo) => toolSelection.has(photo.id)));
    }
    if (!selectedIdsRef.current.size) {
      setSelectedIds(toolSelection);
      setSelectedJpgFiles(projectBridgeSelectedFiles(visibleJpgs, toolSelection));
    }
    setSceneReviewOpen(false);
    if (key === "classification") {
      setToolKey(undefined);
      setSceneReviewOpen(true);
      return;
    }
    setToolKey(key);
  }, [allJpgs, currentLocalFolder, linkedNasFolder, onOpenLinkedTool, rawMatchWorkerReason, remoteFolder, selectedIdsRef, setRawMatchTargetMode, setSceneReviewOpen, setSelectedIds, setSelectedJpgFiles, setToolKey, visibleJpgs]);

  const toolDisabledReason = useCallback((key: BridgeToolKey) => {
    if (key === "local-file-match") return undefined;
    if (scanStatus !== "ready") return "사진 폴더를 먼저 선택해 주세요.";
    if (!selectedIds.size && !visibleJpgs.length) return "현재 화면에 작업할 JPG가 없습니다.";
    if (((key === "raw-match" && !currentLocalFolder) || (linkedNasFolder && key === "classification")) && rawMatchWorkerReason) return rawMatchWorkerReason;
    if (currentLocalFolder) return undefined;
    if ((remoteFolder || linkedNasFolder) && (key === "classification" || key === "raw-match")) return undefined;
    if (remoteFolder) return "이 도구는 현재 로컬 폴더에서만 실행할 수 있습니다.";
    return "사진 폴더를 먼저 선택해 주세요.";
  }, [currentLocalFolder, linkedNasFolder, rawMatchWorkerReason, remoteFolder, scanStatus, selectedIds.size, visibleJpgs.length]);

  return { openTool, toolDisabledReason };
}
