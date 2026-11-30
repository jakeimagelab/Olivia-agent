import type { BridgeGridDirection } from "@/lib/photo-bridge/gridNavigation";
import type { BridgeRectangle } from "@/lib/photo-bridge/marqueeSelection";

export type BridgeGridMetrics = {
  columns: number;
  cardWidth: number;
  columnGap: number;
  rowGap: number;
  cardHeights: readonly number[];
};

export function bridgeGridColumns(width: number, minimum: number, gap: number) {
  return Math.max(1, Math.floor((width + gap) / (minimum + gap)));
}

export function bridgeGridRows(metrics: BridgeGridMetrics, cardKinds: readonly number[]) {
  const heights: number[] = [];
  for (let index = 0; index < cardKinds.length; index += metrics.columns) {
    const row = cardKinds.slice(index, index + metrics.columns);
    heights.push(Math.max(...row.map((kind) => metrics.cardHeights[kind])));
  }
  const offsets = [0];
  for (const height of heights) offsets.push(offsets.at(-1)! + height + metrics.rowGap);
  return { heights, offsets, totalHeight: Math.max(0, offsets.at(-1)! - metrics.rowGap) };
}

export function bridgeGridRowAt(offsets: readonly number[], position: number) {
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high + 1) / 2);
    if (offsets[middle] <= position) low = middle;
    else high = middle - 1;
  }
  return low;
}

export function bridgeGridWindow(offsets: readonly number[], scrollTop: number, viewportHeight: number) {
  const rowCount = offsets.length - 1;
  const firstVisible = bridgeGridRowAt(offsets, scrollTop);
  const lastVisible = Math.min(rowCount, bridgeGridRowAt(offsets, scrollTop + viewportHeight) + 1);
  return {
    firstVisible,
    lastVisible,
    renderStart: Math.max(0, firstVisible - 2),
    renderEnd: Math.min(rowCount, lastVisible + 2),
    prefetchEnd: Math.min(rowCount, bridgeGridRowAt(offsets, scrollTop + 2 * viewportHeight) + 1),
  };
}

export function bridgeGridCardBounds(metrics: BridgeGridMetrics, offsets: readonly number[], index: number, kind: number): BridgeRectangle {
  const left = (index % metrics.columns) * (metrics.cardWidth + metrics.columnGap);
  const top = offsets[Math.floor(index / metrics.columns)];
  return { left, top, right: left + metrics.cardWidth, bottom: top + metrics.cardHeights[kind] };
}

export function bridgeGridTargetIndex(index: number, count: number, columns: number, direction: BridgeGridDirection) {
  if (index < 0) return 0;
  if (direction === "left") return Math.max(0, index - 1);
  if (direction === "right") return Math.min(count - 1, index + 1);
  if (direction === "up") return index >= columns ? index - columns : index;
  const nextRow = (Math.floor(index / columns) + 1) * columns;
  return nextRow < count ? Math.min(count - 1, index + columns) : index;
}

export type BridgeVirtualLayout = {
  columns: number;
  scrollToIndex: (index: number) => void;
  hits: (rectangle: BridgeRectangle) => string[];
};
