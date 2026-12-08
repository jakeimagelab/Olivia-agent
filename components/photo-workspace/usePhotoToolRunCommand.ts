"use client";

import { createContext, useContext, useEffect } from "react";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import type { PhotoToolCommandSlot } from "@/lib/photo-bridge/openPhotoTool";

export const PhotoToolCommandContext = createContext<PhotoToolCommandSlot | null>(null);

export function usePhotoToolRunCommand(run: (task?: BridgeChatTaskHandoff) => void | string | Promise<void | string>) {
  const slot = useContext(PhotoToolCommandContext);
  useEffect(() => {
    if (!slot) return;
    slot.current = async (command, isCurrent, task) => {
      if (command !== "run" || !isCurrent()) return "작업 창에서 현재 폴더를 확인한 뒤 다시 요청해 주세요.";
      return await run(task) || undefined;
    };
    slot.ready?.();
    return () => { slot.current = null; };
  }, [run, slot]);
}
