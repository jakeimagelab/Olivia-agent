export const BRIDGE_STANDALONE_TOOLS = [
  "jpg-prep", "raw-match", "resize", "rename", "tcut", "classification",
  "retouch", "gallery-send", "customer-import",
] as const;

const TOOLS: readonly string[] = BRIDGE_STANDALONE_TOOLS;
export function resolveBridgeStandaloneTool(segment: string): BridgeStandaloneTool | undefined {
  if (segment === "local-file-match") return "raw-match";
  return TOOLS.includes(segment) ? segment as BridgeStandaloneTool : undefined;
}

export type BridgeStandaloneTool = typeof BRIDGE_STANDALONE_TOOLS[number];

export function bridgePhotoToolHref(
  tool: BridgeStandaloneTool,
  target: { folderKey: string; selectionId?: string; localKey?: string; wholeFolder?: boolean; run?: string; handoff?: string },
) {
  const query = new URLSearchParams({ folder: target.folderKey });
  if (target.selectionId) query.set("selection", target.selectionId);
  if (target.localKey) query.set("local", target.localKey);
  if (target.handoff) query.set("handoff", target.handoff);
  if (target.wholeFolder) query.set("whole", "1");
  if (target.run) query.set("run", target.run);
  return `/photo-tools/${tool}?${query}`;
}

export type BridgePhotoToolTarget = {
  folderKey: string;
  row: import("@/lib/photo-bridge/sharedSelection").BridgeSelectionRow | null;
  root: FileSystemDirectoryHandle | null;
  localPath?: string;
  nasPath?: string;
};

export const IMPORTED_BRIDGE_SELECTION = "olivia-bridge:imported-selection";
