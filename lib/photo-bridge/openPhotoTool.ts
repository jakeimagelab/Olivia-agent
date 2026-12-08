import { create } from "zustand";
import type { BridgeChatTaskHandoff } from "./chatPhotoTask";
import type { BridgeStandaloneTool } from "./photoToolLink";

export type OpenPhotoToolContext = {
  windowId: string;
  sessionId: string;
  tool: BridgeStandaloneTool;
  folderKey: string;
  label: string;
  localKey?: string;
  selectionId?: string;
};

export type OpenPhotoToolCommand = "focus" | "preview" | "run";
export type PhotoToolCommandHandler = (
  command: "preview" | "run", isCurrent: () => boolean, task?: BridgeChatTaskHandoff,
) => Promise<string | undefined>;
export type PhotoToolCommandSlot = { current: PhotoToolCommandHandler | null; ready?: () => void };

type OpenPhotoTool = {
  context: OpenPhotoToolContext;
  root: FileSystemDirectoryHandle | null;
  onReturn: () => void;
  commandSlot?: PhotoToolCommandSlot;
};

export const useOpenPhotoTools = create<{ tools: Record<string, OpenPhotoTool> }>(() => ({ tools: {} }));

export function registerOpenPhotoTool(tool: OpenPhotoTool) {
  const { windowId, sessionId } = tool.context;
  useOpenPhotoTools.setState(({ tools }) => ({ tools: { ...tools, [windowId]: tool } }));
  return () => useOpenPhotoTools.setState(({ tools }) => {
    if (tools[windowId]?.context.sessionId !== sessionId) return { tools };
    const next = { ...tools };
    delete next[windowId];
    return { tools: next };
  });
}

export function currentOpenPhotoTool(
  tools: Record<string, OpenPhotoTool>,
  windows: Record<string, { minimized: boolean; zIndex: number }>,
) {
  return Object.values(tools).filter(({ context }) => {
    const window = windows[context.windowId];
    return window && !window.minimized;
  })
    .sort((left, right) => windows[right.context.windowId].zIndex - windows[left.context.windowId].zIndex)[0];
}

export function findOpenPhotoTool(context: OpenPhotoToolContext) {
  const open = useOpenPhotoTools.getState().tools[context.windowId];
  return open?.context.sessionId === context.sessionId && open.context.folderKey === context.folderKey
    && open.context.tool === context.tool ? open : undefined;
}

export async function sendOpenPhotoToolCommand(context: OpenPhotoToolContext, command: "preview" | "run", task?: BridgeChatTaskHandoff) {
  const slot = findOpenPhotoTool(context)?.commandSlot;
  if (slot?.ready) return "작업 창을 준비하고 있습니다.";
  if (slot && !slot.current) {
    // The folder is registered while the controls are still loading.
    await new Promise<void>((resolve) => {
      const ready = () => {
        clearTimeout(timeout);
        slot.ready = undefined;
        resolve();
      };
      const timeout = setTimeout(ready, 8_000);
      slot.ready = ready;
    });
  }
  const handler = slot?.current;
  if (!handler || findOpenPhotoTool(context)?.commandSlot !== slot) return "작업 창에서 현재 폴더를 확인한 뒤 다시 요청해 주세요.";
  return handler(command, () => findOpenPhotoTool(context)?.commandSlot?.current === handler, task);
}
