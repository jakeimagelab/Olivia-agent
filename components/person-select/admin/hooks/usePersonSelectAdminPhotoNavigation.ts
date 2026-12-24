"use client";

import { useCallback, useEffect, useRef, type KeyboardEvent } from "react";

import { bridgeGridNavigationTarget, type BridgeGridDirection } from "@/lib/photo-bridge/gridNavigation";

const ARROW_DIRECTIONS: Record<string, BridgeGridDirection> = {
  ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down",
};
const LOAD_AHEAD = 24;

type Options = {
  /** 화면에 보이는 순서 그대로의 사진. 아직 그리지 않은 "더 보기" 사진도 포함한다. */
  photoIds: readonly string[];
  loadedCount: number;
  onLoadMore: (minimum: number) => void;
  selectedPhotoId: string | null;
  onSelect: (photoId: string) => void;
  previewPhotoId: string | null;
  onPreviewChange: (photoId: string | null) => void;
  blocked: boolean;
  /** 값이 바뀌면 목록이 새로 그려진 것이므로 잃어버린 키보드 초점을 되찾는다. */
  scope: string;
  handleSearchFilterShortcut: (event: KeyboardEvent<HTMLElement>["nativeEvent"]) => boolean;
  onResizeThumbnails: (direction: -1 | 1) => void;
  onMoveOwner: (delta: -1 | 1) => void;
  onOpenParentFolder: () => void;
  onOpenFolder: (path: string) => void;
  onMoveHistory: (step: -1 | 1) => void;
};

/** 사진프로젝트의 키 조작을 Olivia Bridge와 같게 맞춘다. 고객의 별점·컬러는 키로 바꾸지 않는다. */
export function usePersonSelectAdminPhotoNavigation({
  photoIds, loadedCount, onLoadMore, selectedPhotoId, onSelect, previewPhotoId, onPreviewChange, blocked, scope,
  handleSearchFilterShortcut, onResizeThumbnails, onMoveOwner, onOpenParentFolder, onOpenFolder, onMoveHistory,
}: Options) {
  const rootRef = useRef<HTMLElement>(null);
  const pendingFocusRef = useRef<string | null>(null);

  const moveTo = useCallback((photoId: string) => {
    pendingFocusRef.current = photoId;
    const needed = photoIds.indexOf(photoId) + 1 + LOAD_AHEAD;
    if (needed > loadedCount && loadedCount < photoIds.length) onLoadMore(needed);
    onSelect(photoId);
  }, [loadedCount, onLoadMore, onSelect, photoIds]);

  const openPreview = useCallback((photoId: string) => {
    pendingFocusRef.current = photoId;
    onSelect(photoId);
    onPreviewChange(photoId);
  }, [onPreviewChange, onSelect]);
  const closePreview = useCallback(() => onPreviewChange(null), [onPreviewChange]);

  const previewIndex = previewPhotoId ? photoIds.indexOf(previewPhotoId) : -1;
  const movePreview = useCallback((delta: number) => {
    const next = previewIndex < 0 ? undefined : photoIds[previewIndex + delta];
    if (!next) return;
    moveTo(next);
    onPreviewChange(next);
  }, [moveTo, onPreviewChange, photoIds, previewIndex]);

  const moveGrid = useCallback((direction: BridgeGridDirection) => {
    const known = new Set(photoIds);
    const items = [...rootRef.current?.querySelectorAll<HTMLElement>("[data-bridge-photo-id]") ?? []].flatMap((card) => {
      const id = card.dataset.bridgePhotoId ?? "";
      if (!known.has(id)) return [];
      const { left, top, right, bottom } = card.getBoundingClientRect();
      return [{ id, left, top, right, bottom }];
    });
    let target = bridgeGridNavigationTarget({ items, currentId: selectedPhotoId, direction });
    if (target && target === selectedPhotoId && target === items.at(-1)?.id && (direction === "right" || direction === "down")) {
      target = photoIds[photoIds.indexOf(target) + 1] ?? null;
    }
    if (target && target !== selectedPhotoId) moveTo(target);
  }, [moveTo, photoIds, selectedPhotoId]);

  // 확대 화면을 닫은 뒤에는 마지막으로 본 사진에 초점을 둔다.
  useEffect(() => {
    const photoId = pendingFocusRef.current;
    if (!photoId || previewPhotoId || photoId !== selectedPhotoId) return;
    const card = rootRef.current?.querySelector<HTMLElement>(`[data-bridge-photo-id="${CSS.escape(photoId)}"]`);
    if (!card) return;
    pendingFocusRef.current = null;
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [loadedCount, previewPhotoId, selectedPhotoId]);

  useEffect(() => {
    if (document.activeElement === document.body) rootRef.current?.focus({ preventScroll: true });
  }, [scope]);

  const handleKeyboard = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const target = event.target;
    const direction = ARROW_DIRECTIONS[event.key];
    const space = (event.code === "Space" || event.key === " ")
      && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey;
    if (previewPhotoId) {
      if (event.key === "Escape" || space) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) closePreview();
      } else if (direction) {
        event.preventDefault();
        movePreview(direction === "left" || direction === "up" ? -1 : 1);
      }
      return;
    }
    if (handleSearchFilterShortcut(event.nativeEvent)) return;
    if (!(target instanceof HTMLElement) || target.isContentEditable || target.closest("input, textarea, select")) return;
    const command = event.metaKey || event.ctrlKey;
    if (command && ["Equal", "NumpadAdd", "Minus", "NumpadSubtract"].includes(event.code)) {
      event.preventDefault();
      onResizeThumbnails(event.code === "Equal" || event.code === "NumpadAdd" ? 1 : -1);
      return;
    }
    if (blocked || target.closest("[role=dialog]")) return;
    if (space) {
      if (target.closest("a, summary, button:not([data-bridge-photo-id])")) return;
      const id = target.closest<HTMLElement>("[data-bridge-photo-id]")?.dataset.bridgePhotoId ?? selectedPhotoId;
      if (!id || !photoIds.includes(id)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) openPreview(id);
      return;
    }
    if (event.metaKey && !event.altKey && !event.ctrlKey && !event.shiftKey) {
      if (event.code === "BracketLeft" || event.code === "BracketRight") {
        event.preventDefault();
        onMoveHistory(event.code === "BracketLeft" ? -1 : 1);
        return;
      }
      if (direction === "up" || direction === "down") {
        event.preventDefault();
        const path = target.closest<HTMLElement>("[data-bridge-folder-path]")?.dataset.bridgeFolderPath;
        if (direction === "up") onOpenParentFolder();
        else if (path) onOpenFolder(path);
        return;
      }
    }
    if (!direction) return;
    event.preventDefault();
    if (event.altKey && (direction === "up" || direction === "down")) onMoveOwner(direction === "up" ? -1 : 1);
    else moveGrid(direction);
  }, [blocked, closePreview, handleSearchFilterShortcut, moveGrid, movePreview, onMoveHistory, onMoveOwner, onOpenFolder,
    onOpenParentFolder, onResizeThumbnails, openPreview, photoIds, previewPhotoId, selectedPhotoId]);

  return { rootRef, handleKeyboard, openPreview, closePreview, movePreview, previewIndex };
}
