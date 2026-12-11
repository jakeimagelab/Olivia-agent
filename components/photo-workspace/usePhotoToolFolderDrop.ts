"use client";

import { useContext, useEffect, useRef, useState, type DragEvent } from "react";
import { readDroppedPhotoFolder, supportsPhotoFolderDrop } from "@/lib/photo/folderDrop";
import { usePhotoFolderPicker } from "@/lib/photo/useFolderPicker";
import { droppedPhotoToolTarget } from "@/lib/photo-bridge/droppedPhotoToolTarget";
import { queryBridgeFolderTrailPermission } from "@/lib/photo-bridge/recentFolder";
import { useBackgroundJobsStore } from "@/lib/store/useBackgroundJobsStore";
import type { BridgePhotoToolTarget, BridgeStandaloneTool } from "@/lib/photo-bridge/photoToolLink";
import { PhotoToolProgressTarget } from "./usePhotoToolProgress";

const readOnlyTools = new Set<BridgeStandaloneTool>(["raw-match", "retouch", "gallery-send", "customer-import"]);
type PickedTarget = { href: string; target: BridgePhotoToolTarget; revision: number };

export function photoToolFolderPermission(tool: BridgeStandaloneTool) {
  return readOnlyTools.has(tool) ? "read" : "readwrite";
}

export function usePhotoToolFolderDrop(tool: BridgeStandaloneTool, href: string) {
  const { pick, error: pickerError, supported: canPick } = usePhotoFolderPicker();
  const progress = useContext(PhotoToolProgressTarget);
  const chatId = new URL(href, "https://olivia.local").searchParams.get("chat");
  const [canDrop, setCanDrop] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [isOpening, setIsOpening] = useState(false);
  const [openingFolderName, setOpeningFolderName] = useState<string>();
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<PickedTarget>();
  const generation = useRef({ revision: 0 }).current;
  const dragDepth = useRef(0);
  const fileTransfer = (event: DragEvent<HTMLElement>) => event.dataTransfer.types.includes("Files");
  const rawSearchDrop = (event: DragEvent<HTMLElement>) => tool === "raw-match" && event.target instanceof Element
    && Boolean(event.target.closest("[data-raw-search-drop]"));
  const target = picked?.href === href ? picked : undefined;

  useEffect(() => {
    setCanDrop(supportsPhotoFolderDrop());
    return () => { generation.revision++; };
  }, [generation, href]);

  const running = () => {
    const jobs = useBackgroundJobsStore.getState().jobs;
    return jobs[progress?.id ?? ""]?.status === "running" || jobs[chatId ?? ""]?.status === "running"
      || tool === "classification" && jobs["photo-classify"]?.status === "running";
  };

  const select = async (read: Promise<FileSystemDirectoryHandle | null>) => {
    const revision = ++generation.revision;
    setError("");
    setOpeningFolderName(undefined);
    setIsOpening(true);
    try {
      const root = await read;
      if (!root || revision !== generation.revision) return;
      if (running()) throw new Error("현재 작업이 끝난 뒤 폴더를 바꿀 수 있습니다.");
      const readAccess = await queryBridgeFolderTrailPermission([{ name: root.name, handle: root }], "read");
      if (readAccess !== "granted") throw new Error("폴더 읽기 권한을 확인해 주세요. [폴더 선택]으로 다시 열 수 있습니다.");
      if (revision !== generation.revision) return;
      if (tool === "raw-match") setOpeningFolderName(root.name);
      const next = await droppedPhotoToolTarget(root, tool);
      if (revision !== generation.revision) return;
      if (running()) throw new Error("현재 작업이 끝난 뒤 폴더를 바꿀 수 있습니다.");
      setPicked({ href, target: next, revision });
    } catch (cause) {
      if (revision === generation.revision) setError(cause instanceof Error ? cause.message : "놓은 폴더를 열지 못했습니다.");
    } finally {
      if (revision === generation.revision) {
        setIsOpening(false);
        setOpeningFolderName(undefined);
      }
    }
  };

  return {
    target,
    canDrop,
    canPick,
    dragging,
    error: error || pickerError,
    isOpening,
    openingFolderName,
    choose() {
      if (running()) {
        setError("현재 작업이 끝난 뒤 폴더를 바꿀 수 있습니다.");
        return;
      }
      void select(pick(photoToolFolderPermission(tool)));
    },
    events: {
      onDragEnter(event: DragEvent<HTMLElement>) {
        if (!fileTransfer(event) || rawSearchDrop(event)) return;
        event.preventDefault();
        dragDepth.current++;
        setDragging(true);
      },
      onDragOver(event: DragEvent<HTMLElement>) {
        if (!fileTransfer(event) || rawSearchDrop(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = canDrop && !running() ? "copy" : "none";
      },
      onDragLeave(event: DragEvent<HTMLElement>) {
        if (!fileTransfer(event) || rawSearchDrop(event)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragging(false);
      },
      onDrop(event: DragEvent<HTMLElement>) {
        if (!fileTransfer(event)) return;
        event.preventDefault();
        event.stopPropagation();
        dragDepth.current = 0;
        setDragging(false);
        if (rawSearchDrop(event)) return;
        if (running()) {
          setError("현재 작업이 끝난 뒤 폴더를 바꿀 수 있습니다.");
          return;
        }
        void select(readDroppedPhotoFolder(event.dataTransfer));
      },
    },
  };
}
