"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

import type { BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import {
  bridgeGridCardBounds,
  bridgeGridColumns,
  bridgeGridRowAt,
  bridgeGridRows,
  bridgeGridWindow,
  type BridgeGridMetrics,
  type BridgeVirtualLayout,
} from "@/lib/photo-bridge/gridWindow";
import type { BridgeLocalFolderView } from "@/lib/photo-bridge/localFolderView";
import { bridgeRectanglesIntersect } from "@/lib/photo-bridge/marqueeSelection";
import { saveBridgeScrollTop } from "@/lib/photo-bridge/recentFolder";
import { subscribeBridgeThumbnail, type BridgeThumbnailPriority } from "@/lib/photo-bridge/thumbnailCache";
import { hasBridgeThumbnailStorage } from "@/lib/photo-bridge/thumbnailStorage";

export function useOliviaBridgeVirtualGrid({
  view,
  photos,
  selectedIds,
  thumbnailSize,
  scanReady,
  fileAreaRef,
  layoutRef,
  visibleMarkIds,
  leadingFolderCount,
}: {
  view: BridgeLocalFolderView | null;
  photos: readonly BridgeJpgFile[];
  selectedIds: ReadonlySet<string>;
  thumbnailSize: number;
  scanReady: boolean;
  fileAreaRef: RefObject<HTMLDivElement | null>;
  layoutRef: RefObject<BridgeVirtualLayout | null>;
  visibleMarkIds: RefObject<readonly string[]>;
  leadingFolderCount: number;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState<BridgeGridMetrics>();
  const [scroll, setScroll] = useState({ top: 0, height: 0, gridTop: 0 });
  const positionRef = useRef({ id: "", restored: false, top: 0 });
  const warmedRef = useRef({ id: "", done: new Set<string>() });
  const id = view?.id;
  const cacheIdentity = view?.cacheIdentity;
  const hasGrid = Boolean(id && photos.length);
  const canRestore = scanReady || view?.verifying === true;

  useLayoutEffect(() => {
    const grid = gridRef.current;
    const area = fileAreaRef.current;
    if (!id || !grid || !area || !hasGrid) return;
    const probes = Array.from(grid.querySelectorAll<HTMLElement>("[data-bridge-thumb-probe]"));
    const measure = () => {
      const gridStyle = getComputedStyle(grid);
      const columnGap = Number.parseFloat(gridStyle.columnGap) || 0;
      const rowGap = Number.parseFloat(gridStyle.rowGap) || 0;
      const width = grid.getBoundingClientRect().width;
      const columns = bridgeGridColumns(width, thumbnailSize, columnGap);
      const cardWidth = Math.max(thumbnailSize, (width - (columns - 1) * columnGap) / columns);
      for (const probe of probes) probe.style.width = `${cardWidth}px`;
      const cardHeights = probes.map((probe) => probe.getBoundingClientRect().height);
      setMetrics((current) => current?.columns === columns && current.cardWidth === cardWidth
        && current.columnGap === columnGap && current.rowGap === rowGap
        && cardHeights.every((height, index) => height === current.cardHeights[index])
        ? current : { columns, cardWidth, rowGap, columnGap, cardHeights });
      setScroll((current) => current.top === area.scrollTop && current.height === area.clientHeight && current.gridTop === grid.offsetTop
        ? current : { top: area.scrollTop, height: area.clientHeight, gridTop: grid.offsetTop });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    observer.observe(grid);
    for (const probe of probes) observer.observe(probe);
    return () => observer.disconnect();
  }, [fileAreaRef, hasGrid, id, leadingFolderCount, thumbnailSize]);

  const cardKinds = useMemo(() => id ? photos.map((photo) =>
    (photo.relativeDirectory ? 2 : 0) + (selectedIds.has(photo.id) ? 1 : 0)) : [], [id, photos, selectedIds]);
  const rows = useMemo(() => id && metrics ? bridgeGridRows(metrics, cardKinds) : undefined, [cardKinds, id, metrics]);
  const columns = metrics?.columns ?? 1;
  const range = rows ? bridgeGridWindow(rows.offsets, scroll.top - scroll.gridTop, scroll.height) : undefined;
  const renderStart = (range?.renderStart ?? 0) * columns;
  const renderEnd = range ? range.renderEnd * columns : Math.min(48, photos.length);
  const visibleStart = (range?.firstVisible ?? 0) * columns;
  const visibleEnd = range ? range.lastVisible * columns : renderEnd;
  const prefetchEnd = (range?.prefetchEnd ?? 0) * columns;
  const firstList = view?.diagnostics.firstList;

  useLayoutEffect(() => {
    const area = fileAreaRef.current;
    if (!id || !hasGrid || !area) return;
    if (positionRef.current.id !== id) positionRef.current = { id, restored: false, top: 0 };
    const position = positionRef.current;
    let frame = 0;
    let writeTimer: ReturnType<typeof setTimeout> | undefined;
    const persist = () => {
      if (cacheIdentity && position.restored) void saveBridgeScrollTop(cacheIdentity, position.top).catch(() => undefined);
    };
    const onScroll = () => {
      const active = document.activeElement;
      if (active?.closest("[data-bridge-photo-id]") && area.contains(active)) area.focus({ preventScroll: true });
      position.top = area.scrollTop;
      clearTimeout(writeTimer);
      writeTimer = setTimeout(persist, 250);
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setScroll({ top: area.scrollTop, height: area.clientHeight, gridTop: gridRef.current?.offsetTop ?? 0 });
      });
    };
    area.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      area.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
      clearTimeout(writeTimer);
      persist();
    };
  }, [cacheIdentity, fileAreaRef, hasGrid, id]);

  useLayoutEffect(() => {
    const area = fileAreaRef.current;
    if (!id || !area || !canRestore || !rows || !hasGrid || positionRef.current.restored) return;
    area.scrollTop = view.scrollTop;
    positionRef.current.restored = true;
    positionRef.current.top = area.scrollTop;
    setScroll({ top: area.scrollTop, height: area.clientHeight, gridTop: gridRef.current?.offsetTop ?? 0 });
  }, [canRestore, fileAreaRef, hasGrid, id, rows, view]);

  useLayoutEffect(() => {
    const area = fileAreaRef.current;
    const grid = gridRef.current;
    if (!id || !area || !grid || !rows || !metrics) return;
    layoutRef.current = {
      columns,
      scrollToIndex(index) {
        const bounds = bridgeGridCardBounds(metrics, rows.offsets, index, cardKinds[index]);
        const top = grid.offsetTop + bounds.top;
        const bottom = grid.offsetTop + bounds.bottom;
        if (top < area.scrollTop) area.scrollTop = top;
        else if (bottom > area.scrollTop + area.clientHeight) area.scrollTop = bottom - area.clientHeight;
      },
      hits(rectangle) {
        const gridRect = grid.getBoundingClientRect();
        const local = {
          left: rectangle.left - gridRect.left, right: rectangle.right - gridRect.left,
          top: rectangle.top - gridRect.top, bottom: rectangle.bottom - gridRect.top,
        };
        const start = bridgeGridRowAt(rows.offsets, local.top) * columns;
        const end = Math.min(photos.length, (bridgeGridRowAt(rows.offsets, local.bottom) + 1) * columns);
        const ids: string[] = [];
        const mounted = new Set<string>();
        for (const card of grid.querySelectorAll<HTMLElement>("[data-bridge-photo-id]")) {
          const id = card.dataset.bridgePhotoId!;
          mounted.add(id);
          if (bridgeRectanglesIntersect(rectangle, card.getBoundingClientRect())) ids.push(id);
        }
        for (let index = start; index < end; index += 1) {
          if (mounted.has(photos[index].id)) continue;
          const bounds = bridgeGridCardBounds(metrics, rows.offsets, index, cardKinds[index]);
          if (bridgeRectanglesIntersect(local, bounds)) ids.push(photos[index].id);
        }
        return ids;
      },
    };
    return () => { layoutRef.current = null; };
  }, [cardKinds, columns, fileAreaRef, id, layoutRef, metrics, photos, rows]);

  useLayoutEffect(() => {
    visibleMarkIds.current = id ? photos.slice(visibleStart, visibleEnd).map((photo) => photo.id) : [];
    return () => { visibleMarkIds.current = []; };
  }, [id, photos, visibleEnd, visibleMarkIds, visibleStart]);

  useEffect(() => {
    if (!hasGrid || !firstList) return;
    const frame = requestAnimationFrame(firstList);
    return () => cancelAnimationFrame(frame);
  }, [firstList, hasGrid]);

  useEffect(() => {
    if (!id || prefetchEnd <= renderEnd) return;
    const pending = photos.slice(renderEnd, prefetchEnd).map((photo) => subscribeBridgeThumbnail(photo, { priority: 1 }));
    return () => { for (const item of pending) item.release(); };
  }, [id, photos, prefetchEnd, renderEnd]);

  useEffect(() => {
    if (!id || !cacheIdentity || !scanReady || !prefetchEnd || !navigator.storage?.getDirectory) return;
    if (warmedRef.current.id !== id) warmedRef.current = { id, done: new Set() };
    const warmed = warmedRef.current.done;
    let cursor = Math.max(prefetchEnd, renderEnd);
    let disposed = false;
    let timer = 0;
    let task: ReturnType<typeof subscribeBridgeThumbnail> | undefined;
    const idle = typeof window.requestIdleCallback === "function";
    const schedule = () => {
      timer = idle ? window.requestIdleCallback(warmNext) : window.setTimeout(warmNext, 100);
    };
    function warmNext() {
      let photo = photos[cursor++];
      while (photo && warmed.has(photo.id)) photo = photos[cursor++];
      if (!photo || disposed) return;
      const photoId = photo.id;
      task = subscribeBridgeThumbnail(photo, {
        priority: 2,
        onSettled: () => {
          warmed.add(photoId);
          task?.release();
          task = undefined;
          if (!disposed) schedule();
        },
      });
    }
    void hasBridgeThumbnailStorage().then((available) => {
      if (available && !disposed) schedule();
    });
    return () => {
      disposed = true;
      if (idle) window.cancelIdleCallback(timer);
      else window.clearTimeout(timer);
      task?.release();
    };
  }, [cacheIdentity, id, photos, prefetchEnd, renderEnd, scanReady]);

  const paddingTop = rows?.offsets[range?.renderStart ?? 0] ?? 0;
  const paddingBottom = rows && range && range.renderEnd < rows.heights.length
    ? rows.totalHeight - rows.offsets[range.renderEnd] + (metrics?.rowGap ?? 0) : 0;

  return {
    gridRef,
    photos: id ? photos.slice(renderStart, renderEnd) : photos,
    columns: id ? metrics?.columns : undefined,
    rowHeights: range && rows ? rows.heights.slice(range.renderStart, range.renderEnd) : [],
    paddingTop,
    paddingBottom,
    priority(offset: number): BridgeThumbnailPriority {
      const index = renderStart + offset;
      if (index >= visibleStart && index < visibleEnd) return 0;
      return index >= visibleEnd && index < prefetchEnd ? 1 : 2;
    },
  };
}
