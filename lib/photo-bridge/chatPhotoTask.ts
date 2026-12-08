import type { BridgePhotoFilter, BridgePhotoOptions, BridgePhotoTaskKind } from "@/lib/olivia/capabilities/photoTaskKeywords";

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
