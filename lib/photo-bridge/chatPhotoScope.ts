import type { BridgePhotoFilter } from "@/lib/photo-bridge/chatPhotoTask";
import type { BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import { resolveBridgeColorLabels, resolveBridgeRatings, type BridgeColorLabels } from "@/lib/photo-bridge/labels";

const colors = { red: 6, yellow: 7, green: 8, blue: 9 } as const;
export const bridgeChatColorNames = { red: "빨강", yellow: "노랑", green: "초록", blue: "파랑", purple: "보라" } as const;
export const bridgeChatSourceNames = { adobe: "어도비", olivia: "올리비아", both: "올리비아·어도비" } as const;

export function bridgeChatTargetLabel(filter: BridgePhotoFilter, source?: BridgeSelectionRow["source"], savedRating?: number | null) {
  const rating = filter.rating;
  return [
    bridgeChatSourceNames[filter.source ?? source ?? "adobe"],
    rating ? "★" + rating.value + (rating.atLeast ? " 이상" : "") : savedRating ? "★" + savedRating + " 이상" : "",
    filter.color ? bridgeChatColorNames[filter.color] : "",
  ].filter(Boolean).join(" ");
}

type AdobeMarks = { ratings: Record<string, number>; colors: BridgeColorLabels; purple: ReadonlySet<string> };

export function bridgeChatFilterPaths(filter: BridgePhotoFilter, row: BridgeSelectionRow | null, adobe?: AdobeMarks): string[] {
  const source = filter.source ?? row?.source ?? "adobe";
  const state = row?.selection_state;
  const adobeOnly = filter.source === "adobe" && (filter.rating || filter.color) ? adobe : undefined;
  const ratings = adobeOnly?.ratings ?? (!adobe && source === row?.source ? row.ratings : resolveBridgeRatings(
    source, state?.oliviaRatings ?? {}, adobe?.ratings ?? state?.adobeRatings ?? {}, state?.ratingEdits ?? {},
  ));
  const colorLabels = adobeOnly?.colors ?? (!adobe && source === row?.source ? row.color_labels : resolveBridgeColorLabels(
    source, state?.oliviaColors ?? {}, adobe?.colors ?? state?.adobeColors ?? {},
  ));
  const selected = new Set(row?.selected_files);
  if (!filter.rating && !filter.color && !filter.source) return [...selected];
  const paths = new Set([...Object.keys(ratings), ...Object.keys(colorLabels), ...(adobe?.purple ?? []),
    ...(source === "adobe" ? [] : state?.manual ?? [])]);
  const excluded = new Set(row?.excluded);
  const removed = new Set(state?.removed);
  return [...paths].filter((path) => {
    if (excluded.has(path) || filter.mode === "selection" && !selected.has(path)) return false;
    if (filter.rating && (filter.rating.atLeast ? ratings[path] < filter.rating.value || !ratings[path] : ratings[path] !== filter.rating.value)) return false;
    if (filter.color === "purple") return source !== "olivia" && Boolean(adobe?.purple.has(path)) && (adobeOnly || !state?.oliviaColors[path]);
    if (filter.color) return colorLabels[path] === colors[filter.color];
    return Boolean(filter.rating) || (!removed.has(path) && (ratings[path] || colorLabels[path] || source !== "olivia" && adobe?.purple.has(path) || state?.manual.includes(path)));
  }).sort((a, b) => a.localeCompare(b, "ko", { numeric: true }));
}
