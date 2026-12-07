import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
  normalizeBridgeSelectionKey,
  normalizeBridgeSelectionPath,
  type BridgeSelectionRow,
  type BridgeSelectionSnapshot,
} from "@/lib/photo-bridge/sharedSelection";

function pathSchema(normalize: (value: string) => string) {
  return z.string().min(1).max(4096).transform((value, ctx) => {
    try {
      return normalize(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "폴더나 사진 경로를 확인해 주세요." });
      return z.NEVER;
    }
  });
}

export const folderKeySchema = pathSchema(normalizeBridgeSelectionKey);
const filePath = pathSchema(normalizeBridgeSelectionPath).refine((path) => /\.jpe?g$/iu.test(path));
const paths = z.array(filePath).max(25_000).transform((items) => [...new Set(items)]);
const rating = z.int().min(1).max(5);
const ratingEdit = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]);
const color = z.union([z.literal(6), z.literal(7), z.literal(8), z.literal(9)]);
const ratings = z.record(filePath, rating);
const colors = z.record(filePath, color);

export const bridgeSelectionWriteSchema = z.strictObject({
  nas_path: z.string().max(4096).nullable(),
  local_label: z.string().min(1).max(4096),
  source: z.enum(["olivia", "adobe", "both"]),
  selected_files: paths,
  ratings,
  color_labels: colors,
  excluded: paths,
  selection_state: z.strictObject({
    manual: paths,
    removed: paths,
    oliviaRatings: ratings,
    ratingEdits: z.record(filePath, ratingEdit),
    oliviaColors: colors,
    adobeRatings: ratings,
    adobeColors: colors,
    fileCount: z.int().min(0).optional(),
    selectedSizes: z.record(filePath, z.int().positive()).optional(),
    criteria: z.strictObject({
      rating: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]).nullable(),
      color: color.nullable(),
      view: z.enum(["all", "starred", "colored"]),
    }),
  }),
  client_id: z.uuid().nullable(),
  workflow_run_id: z.uuid().nullable(),
  updated_at: z.iso.datetime().refine((date) => Date.parse(date) <= Date.now() + 300_000),
});

export async function readBridgeSelection(
  db: SupabaseClient, search: { folderKey: string } | { id: string } | { latest: true },
): Promise<BridgeSelectionRow | null> {
  const query = db.from("bridge_selections").select("*");
  const filtered = "folderKey" in search ? query.eq("folder_key", search.folderKey)
    : "id" in search ? query.eq("id", search.id)
    : query.order("updated_at", { ascending: false }).limit(1);
  const { data, error } = await filtered.maybeSingle();
  if (error) throw error;
  return data as BridgeSelectionRow | null;
}

export async function saveBridgeSelection(db: SupabaseClient, snapshot: BridgeSelectionSnapshot) {
  const { data, error } = await db.rpc("save_bridge_selection", { snapshot }).maybeSingle();
  if (error) throw error;
  return data as BridgeSelectionRow | null;
}
