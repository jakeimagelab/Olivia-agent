export const BRIDGE_PHOTO_TASKS = [
  "jpg-prep", "classification", "classification-review", "raw-match", "resize",
  "rename", "tcut", "retouch", "gallery-send", "customer-import",
] as const;

export type BridgePhotoTaskKind = typeof BRIDGE_PHOTO_TASKS[number];

export function isBridgeSceneTask(task: BridgePhotoTaskKind) {
  return task === "classification" || task === "classification-review";
}

export const BRIDGE_PHOTO_COLORS = ["red", "yellow", "green", "blue", "purple"] as const;
export type BridgePhotoColor = typeof BRIDGE_PHOTO_COLORS[number];
export type BridgePhotoFilter = {
  mode: "auto" | "selection" | "all";
  rating?: { value: number; atLeast: boolean };
  color?: BridgePhotoColor;
  source?: "olivia" | "adobe" | "both";
};
export type BridgePhotoOptions = {
  longEdge?: number;
  quality?: number;
  pattern?: string;
  prefix?: string;
  startNumber?: number;
  digits?: number;
  classification?: "all" | "연출" | "프로필";
};

export type BridgePhotoTask = {
  jpgPrepCommand?: "run";
  runOpenTool?: true;
  task: BridgePhotoTaskKind;
  folder?: string;
  filter: BridgePhotoFilter;
  options: BridgePhotoOptions;
};

export type BridgePhotoRequest = {
  kind: "execute" | "confirm" | "question" | "cancel" | "invalid";
  tasks: BridgePhotoTask[];
  message?: string;
};

export type BridgeChatJob = {
  id: string;
  kind: "remote" | "project" | "local";
  task: BridgePhotoTaskKind;
  label: string;
  count?: number;
  next?: string;
};

export type BridgeChatChoice = { label: string; value: string };

export type BridgeChatTaskHandoff = {
  id: string;
  href?: string;
  task: BridgePhotoTaskKind;
  folderKey: string;
  filter: BridgePhotoFilter;
  options: BridgePhotoOptions;
  selectedPaths?: string[];
  sizes?: Record<string, number>;
  count?: number;
  localMarks?: true;
  clientId?: string;
  workflowRunId?: string;
  nasPath?: string;
  localKey?: string;
  updatedAt?: string;
  sourceTool?: import("./openPhotoTool").OpenPhotoToolContext;
  confirmWhole?: true;
  prepareFirst?: true;
  jpgPrepProjectId?: string;
};

const prefix = "olivia-bridge:chat-task:";

export function rememberBridgeChatTask(href: string, handoff: BridgeChatTaskHandoff) {
  sessionStorage.setItem(prefix + handoff.id, JSON.stringify({ href, handoff: { ...handoff, href }, expiresAt: Date.now() + 30 * 60_000 }));
}

export function readBridgeChatTask(route: URL): BridgeChatTaskHandoff | undefined {
  const id = route.searchParams.get("chat");
  if (!id) return;
  try {
    const entry = JSON.parse(sessionStorage.getItem(prefix + id) ?? "null") as {
      href: string; handoff: BridgeChatTaskHandoff; expiresAt: number;
    } | null;
    if (entry?.href === route.pathname + route.search && entry.expiresAt > Date.now() && entry.handoff.id === id) return entry.handoff;
  } catch {
    // A reopened tab can still show the normal tool and its manual controls.
  }
}

export function claimBridgeChatTask(id: string) {
  const key = prefix + id + ":started";
  if (sessionStorage.getItem(key)) return false;
  sessionStorage.setItem(key, "1");
  return true;
}
