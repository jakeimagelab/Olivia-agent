"use client";

import { useEffect } from "react";
import { claimBridgeChatTask, type BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";

export function useBridgeChatAutostart(task: BridgeChatTaskHandoff | undefined, ready: boolean, start: () => void | Promise<void>) {
  useEffect(() => {
    if (task && ready && claimBridgeChatTask(task.id)) void start();
  }, [ready, start, task]);
}
