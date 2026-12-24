"use client";

import { useCallback, useEffect, useRef, type KeyboardEvent } from "react";

import type { AdminMarkCommand } from "@/lib/person-select/adminMarks";
import type { CustomerColorLabel, CustomerRating } from "@/lib/person-select/customerSelection";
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
  /** extend는 ⇧+방향키처럼 처음 고른 사진부터 이어서 고를 때다. */
  onSelect: (photoId: string, extend?: boolean) => void;
  onSelectAll?: () => void;
  /** 별점·컬러·빼기. 사진을 확대해 보는 중이면 그 사진만, 아니면 고른 사진 모두(null). */
  onMark?: (command: AdminMarkCommand, photoIds: string[] | null) => void;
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

function markCommandFor(event: KeyboardEvent<HTMLElement>): AdminMarkCommand | null {
  if (event.metaKey || event.ctrlKey) return null;
  if (event.altKey) return event.key === "Delete" ? { kind: "remove" } : null;
  if (/^[0-5]$/u.test(event.key)) return { kind: "rating", rating: Number(event.key) as 0 | CustomerRating };
  if (/^[6-9]$/u.test(event.key)) return { kind: "color", label: Number(event.key) as CustomerColorLabel };
  // 한글 입력 상태에서도 X 자리를 누르면 빠지게 한다.
  return event.key.toLowerCase() === "x" || event.code === "KeyX" ? { kind: "remove" } : null;
}

/** 사진프로젝트의 키 조작을 Olivia Bridge와 같게 맞춘다. */
export function usePersonSelectAdminPhotoNavigation({
  photoIds, loadedCount, onLoadMore, selectedPhotoId, onSelect, onSelectAll, onMark, previewPhotoId, onPreviewChange, blocked, scope,
  handleSearchFilterShortcut, onResizeThumbnails, onMoveOwner, onOpenParentFolder, onOpenFolder, onMoveHistory,
}: Options) {
  const rootRef = useRef<HTMLElement>(null);
  const pendingFocusRef = useRef<string | null>(null);

  const moveTo = useCallback((photoId: string, extend = false) => {
    pendingFocusRef.current = photoId;
    const needed = photoIds.indexOf(photoId) + 1 + LOAD_AHEAD;
    if (needed > loadedCount && loadedCount < photoIds.length) onLoadMore(needed);
    if (extend) onSelect(photoId, true);
    else onSelect(photoId);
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

  const moveGrid = useCallback((direction: BridgeGridDirection, extend: boolean) => {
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
    if (target && target !== selectedPhotoId) moveTo(target, extend);
  }, [moveTo, photoIds, selectedPhotoId]);

  // 고친 사진이 지금 목록에서 빠지면 Bridge처럼 바로 옆 사진으로 넘어간다.
  const listRef = useRef({ scope, photoIds });
  useEffect(() => {
    const before = listRef.current;
    listRef.current = { scope, photoIds };
    const current = previewPhotoId ?? selectedPhotoId;
    if (!current || photoIds.includes(current)) return;
    const index = before.scope === scope ? before.photoIds.indexOf(current) : -1;
    const remaining = new Set(photoIds);
    const next = index < 0 ? undefined : before.photoIds.slice(index + 1).find((id) => remaining.has(id))
      ?? before.photoIds.slice(0, index).reverse().find((id) => remaining.has(id));
    if (next) moveTo(next);
    if (previewPhotoId) onPreviewChange(next ?? null);
    // 초점을 쥔 사진이 사라져도 Esc와 방향키가 계속 들어야 한다.
    if (document.activeElement === document.body) rootRef.current?.focus({ preventScroll: true });
  }, [moveTo, onPreviewChange, photoIds, previewPhotoId, scope, selectedPhotoId]);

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
      } else if (onMark) {
        const command = markCommandFor(event);
        if (!command) return;
        event.preventDefault();
        if (!event.repeat) onMark(command, [previewPhotoId]);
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
    if (onSelectAll && command && !event.altKey && event.code === "KeyA") {
      event.preventDefault();
      onSelectAll();
      return;
    }
    const mark = onMark ? markCommandFor(event) : null;
    if (mark) {
      event.preventDefault();
      if (!event.repeat) onMark?.(mark, null);
      return;
    }
    if (!direction) return;
    event.preventDefault();
    if (event.altKey && (direction === "up" || direction === "down")) onMoveOwner(direction === "up" ? -1 : 1);
    else moveGrid(direction, event.shiftKey);
  }, [blocked, closePreview, handleSearchFilterShortcut, moveGrid, movePreview, onMoveHistory, onMoveOwner, onMark, onOpenFolder,
    onOpenParentFolder, onResizeThumbnails, onSelectAll, openPreview, photoIds, previewPhotoId, selectedPhotoId]);

  return { rootRef, handleKeyboard, openPreview, closePreview, movePreview, previewIndex };
}
