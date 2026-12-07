export const BRIDGE_STANDALONE_TOOLS = [
  "jpg-prep", "raw-match", "resize", "rename", "tcut", "classification",
  "retouch", "gallery-send", "customer-import",
] as const;

export type BridgeStandaloneTool = typeof BRIDGE_STANDALONE_TOOLS[number];

export function bridgePhotoToolHref(
  tool: BridgeStandaloneTool,
  target: { folderKey: string; selectionId?: string; wholeFolder?: boolean; run?: boolean },
) {
  const query = new URLSearchParams({ folder: target.folderKey });
  if (target.selectionId) query.set("selection", target.selectionId);
  if (target.wholeFolder) query.set("whole", "1");
  if (target.run) query.set("run", "1");
  return `/photo-tools/${tool}?${query}`;
}
