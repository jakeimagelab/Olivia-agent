export const BRIDGE_STANDALONE_TOOLS = [
  "jpg-prep", "select", "raw-match", "resize", "rename", "tcut", "classification",
  "retouch", "gallery-send", "customer-import",
] as const;

const TOOLS: readonly string[] = BRIDGE_STANDALONE_TOOLS;
export function resolveBridgeStandaloneTool(segment: string): BridgeStandaloneTool | undefined {
  if (segment === "local-file-match") return "raw-match";
  return TOOLS.includes(segment) ? segment as BridgeStandaloneTool : undefined;
}

export type BridgeStandaloneTool = typeof BRIDGE_STANDALONE_TOOLS[number];

export const BRIDGE_STANDALONE_TOOL_TITLES: Record<BridgeStandaloneTool, string> = {
  "jpg-prep": "JPG 정리",
  select: "사진 셀렉",
  "raw-match": "RAW 매칭",
  resize: "리사이즈",
  rename: "이름변경",
  tcut: "T컷 정리",
  classification: "사진 분류",
  retouch: "사진 보정",
  "gallery-send": "고객 셀렉 갤러리로 보내기",
  "customer-import": "고객 선택 불러오기",
};

export function bridgeStandaloneToolFromHref(href: string) {
  const path = new URL(href, "https://olivia.local").pathname;
  if (!path.startsWith("/photo-tools/")) return undefined;
  return resolveBridgeStandaloneTool(path.slice("/photo-tools/".length).replace(/\/$/, ""));
}

export function bridgePhotoToolWindowId(href: string) {
  const tool = bridgeStandaloneToolFromHref(href);
  return tool ? `photo-tool:${tool}` : undefined;
}

export function bridgePhotoToolHref(
  tool: BridgeStandaloneTool,
  target?: { folderKey: string; selectionId?: string; localKey?: string; wholeFolder?: boolean; run?: string; handoff?: string; chat?: string; fileScope?: string },
) {
  if (!target) return `/photo-tools/${tool}`;
  const query = new URLSearchParams({ folder: target.folderKey });
  if (target.selectionId) query.set("selection", target.selectionId);
  if (target.localKey) query.set("local", target.localKey);
  if (target.handoff) query.set("handoff", target.handoff);
  if (target.wholeFolder) query.set("whole", "1");
  if (target.run) query.set("run", target.run);
  if (target.chat) query.set("chat", target.chat);
  if (target.fileScope) query.set("files", target.fileScope);
  return `/photo-tools/${tool}?${query}`;
}

export type BridgePhotoToolTarget = {
  folderKey: string;
  row: import("@/lib/photo-bridge/sharedSelection").BridgeSelectionRow | null;
  root: FileSystemDirectoryHandle | null;
  localPath?: string;
  localKey?: string;
  nasPath?: string;
  selectionNotice?: string;
};

export const IMPORTED_BRIDGE_SELECTION = "olivia-bridge:imported-selection";
