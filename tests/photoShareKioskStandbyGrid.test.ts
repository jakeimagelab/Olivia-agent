import { describe, expect, it } from "vitest";

import { kioskGridColumn, kioskGridRow, kioskStandbyHasPortraitCells, layoutKioskStandbyGrid } from "@/lib/photo-share/kiosk/standbyGrid";
import { KIOSK_GRID_DEFAULTS, kioskGridSettings, type KioskPhoto } from "@/lib/photo-share/kiosk/types";

const kearney = kioskGridSettings({
  grid_theme: "light", grid_columns: 9, grid_rows: 17,
  grid_center_column: 3, grid_center_row: 7, grid_center_width: 5, grid_center_height: 5,
});

const group = (index: number): KioskPhoto => ({
  id: String(index), file_name: "group.jpg", asset_id: "asset", grid_span: 2, is_horizontal: true,
});

function newestFirst(count: number) {
  return Array.from({ length: count }, (_, index) => group(count - index - 1));
}

describe("kiosk standby grid", () => {
  it.each([[0, 0, 128], [60, 60, 68], [128, 128, 0], [149, 128, 0]])(
    "places %i Kearney uploads into %i single cells with %i empty cells",
    (count, filled, empty) => {
      const portraitCells = kioskStandbyHasPortraitCells(kearney, false);
      const layout = layoutKioskStandbyGrid(newestFirst(count), kearney, portraitCells);
      expect(portraitCells).toBe(false);
      expect(layout.capacity).toBe(128);
      expect(layout.tiles).toHaveLength(filled);
      expect(layout.filled).toBe(filled);
      expect(layout.empty).toHaveLength(empty);
      expect(layout.tiles.every(({ span }) => span === 1)).toBe(true);
      expect([...layout.slotNumbers.keys()].every((slot) => {
        const row = kioskGridRow(slot, 9);
        const column = kioskGridColumn(slot, 9);
        return row < 7 || row > 11 || column < 3 || column > 7;
      })).toBe(true);
    },
  );

  it("matches the light reference fill order and does not move existing photos when uploads arrive", () => {
    const original = layoutKioskStandbyGrid(newestFirst(60), kearney, false);
    const grown = layoutKioskStandbyGrid(newestFirst(128), kearney, false);
    const slots = [...original.slotNumbers.keys()];
    expect(original.tiles.map(({ slot }) => slot)).toEqual(Array.from({ length: 60 }, (_, index) => slots[(index * 37) % 128]));
    expect(grown.tiles.slice(0, 60)).toEqual(original.tiles);
  });

  it("keeps stored slots and frees the deleted slot without moving other stored photos", () => {
    const photos = [{ ...group(1), grid_slot: 15 }, { ...group(0), grid_slot: 2 }];
    expect(layoutKioskStandbyGrid(photos, kearney, false).tiles.map(({ slot }) => slot)).toEqual([15, 2]);
    const afterDeletion = layoutKioskStandbyGrid(photos.slice(1), kearney, false);
    expect(afterDeletion.tiles.map(({ slot }) => slot)).toEqual([2]);
    expect(afterDeletion.empty).toContain(15);
  });

  it("leaves a cleared custom slot empty while overflow stays in the gallery", () => {
    const photos = [{ ...group(2), grid_slot: null }, { ...group(1), grid_slot: 15 }, { ...group(0), grid_slot: 2 }];
    const full = layoutKioskStandbyGrid(photos, kearney, false);
    expect(full.tiles.map(({ photo }) => photo.id)).toEqual(["1", "0"]);

    const afterDeletion = layoutKioskStandbyGrid([photos[0], photos[2]], kearney, false);
    expect(afterDeletion.filled).toBe(1);
    expect(afterDeletion.empty).toContain(15);
  });

  it("retains legacy group spans and applies cell orientation to configurable grids", () => {
    const firstPhoto = { ...group(0), grid_slot: 12 };
    expect(kioskStandbyHasPortraitCells(KIOSK_GRID_DEFAULTS, false)).toBe(true);
    expect(kioskStandbyHasPortraitCells(KIOSK_GRID_DEFAULTS, true)).toBe(false);
    expect(layoutKioskStandbyGrid([firstPhoto], KIOSK_GRID_DEFAULTS, true)).toMatchObject({
      capacity: 104, filled: 2, tiles: [{ slot: 12, span: 2 }],
    });
    expect(layoutKioskStandbyGrid([firstPhoto], KIOSK_GRID_DEFAULTS, false)).toMatchObject({
      capacity: 104, filled: 2, tiles: [{ slot: 12, span: 2 }],
    });

    const custom = kioskGridSettings({ grid_theme: "light" });
    expect(layoutKioskStandbyGrid([firstPhoto], custom, true)).toMatchObject({
      filled: 2, tiles: [{ slot: 12, span: 2 }],
    });
    expect(layoutKioskStandbyGrid([firstPhoto], custom, false)).toMatchObject({
      filled: 1, tiles: [{ slot: 12, span: 1 }],
    });
  });

  it("finds every slot when a custom layout capacity is a multiple of the light reference stride", () => {
    const custom = kioskGridSettings({
      ...kearney, grid_columns: 8, grid_rows: 5,
      grid_center_column: 4, grid_center_row: 3, grid_center_width: 3, grid_center_height: 1,
    });
    const layout = layoutKioskStandbyGrid(newestFirst(37), custom, false);
    expect(layout.capacity).toBe(37);
    expect(new Set(layout.tiles.map(({ slot }) => slot)).size).toBe(37);
    expect(layout.empty).toHaveLength(0);
  });
});
