import { isLegacyKioskGrid, type KioskGridSettings, type KioskPhoto } from "@/lib/photo-share/kiosk/types";

export type KioskStandbyTile = { photo: KioskPhoto; slot: number; span: 1 | 2 };

export function kioskGridRow(slot: number, columns: number) {
  return Math.floor((slot - 1) / columns) + 1;
}

export function kioskGridColumn(slot: number, columns: number) {
  return (slot - 1) % columns + 1;
}

export function kioskStandbyHasPortraitCells(grid: KioskGridSettings, landscape: boolean) {
  const width = landscape ? 1366 : 1024;
  const height = landscape ? 1024 : 1366;
  const cellWidth = (width - 20 - 4 * (grid.grid_columns - 1)) / grid.grid_columns;
  // Allow for the title, footer and their gaps in the fixed-size reference stage.
  const chromeHeight = grid.grid_theme === "light" ? 84 : 80;
  const cellHeight = (height - chromeHeight - 4 * (grid.grid_rows - 1)) / grid.grid_rows;
  return cellHeight > cellWidth;
}

function commonDivisor(a: number, b: number): number {
  return b === 0 ? a : commonDivisor(b, a % b);
}

export function layoutKioskStandbyGrid(photos: readonly KioskPhoto[], grid: KioskGridSettings, portraitCells: boolean) {
  const { grid_columns: columns, grid_rows: rows, grid_center_row: firstRow, grid_center_column: firstColumn,
    grid_center_height: centerHeight, grid_center_width: centerWidth, grid_theme: theme } = grid;
  const lastRow = firstRow + centerHeight - 1;
  const lastColumn = firstColumn + centerWidth - 1;

  const slots = Array.from({ length: columns * rows }, (_, index) => index + 1).filter((slot) => {
    const row = kioskGridRow(slot, columns);
    const column = kioskGridColumn(slot, columns);
    return row < firstRow || row > lastRow || column < firstColumn || column > lastColumn;
  });
  const slotNumbers = new Map(slots.map((slot, index) => [slot, index + 1]));
  const occupied = new Set<number>();
  const tiles: KioskStandbyTile[] = [];

  function distanceFromCenter(slot: number) {
    const row = kioskGridRow(slot, columns);
    const column = kioskGridColumn(slot, columns);
    return Math.max(firstRow - row, row - lastRow, 0) ** 2
      + Math.max(firstColumn - column, column - lastColumn, 0) ** 2;
  }

  function fits(slot: number, span: 1 | 2) {
    if (!slotNumbers.has(slot) || occupied.has(slot)) return false;
    return span === 1 || (kioskGridColumn(slot, columns) < columns
      && slotNumbers.has(slot + 1) && !occupied.has(slot + 1));
  }

  function place(photo: KioskPhoto, slot: number, span: 1 | 2) {
    occupied.add(slot);
    if (span === 2) occupied.add(slot + 1);
    tiles.push({ photo, slot, span });
  }

  // Legacy projects keep the stored slot. New arrivals use the reference's
  // permutation for light grids and the existing center-out order for dark grids.
  let stride = 37;
  while (slots.length > 1 && commonDivisor(stride, slots.length) !== 1) stride += 1;
  const fillOrder = theme === "light"
    ? slots.map((_, index) => slots[(index * stride) % slots.length])
    : [...slots].sort((a, b) => distanceFromCenter(a) - distanceFromCenter(b));
  const unplaced: { photo: KioskPhoto; span: 1 | 2 }[] = [];
  const legacy = isLegacyKioskGrid(grid);

  for (const photo of photos) {
    const span = (legacy || portraitCells) && photo.grid_span === 2 ? 2 : 1;
    const slot = photo.grid_slot;
    // Custom grids persist their placement. An explicit null marks an upload
    // that stays in the gallery, even after a previously filled slot is cleared.
    if (!legacy && slot === null) continue;
    if (slot != null && fits(slot, span)) place(photo, slot, span);
    else unplaced.push({ photo, span });
  }

  // The public photo list is newest first, and arrivals retain their positions
  // when uploads append at its head.
  for (const { photo, span } of unplaced.reverse()) {
    if (occupied.size === slots.length) break;
    const slot = fillOrder.find((candidate) => fits(candidate, span));
    if (slot !== undefined) place(photo, slot, span);
  }

  return {
    tiles,
    empty: slots.filter((slot) => !occupied.has(slot)),
    filled: occupied.size,
    capacity: slots.length,
    slotNumbers,
  };
}
