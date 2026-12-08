import { parseBridgePhotoTask } from "./photoTaskKeywords";

export type BridgePhotoIntent = "jpg-prep" | "raw-match" | "resize" | "rename";

/** Older embedded consumers only accept the four implicit-folder intents. */
export function bridgePhotoIntent(message: string): BridgePhotoIntent | undefined {
  const request = parseBridgePhotoTask(message);
  const task = request?.tasks[0];
  if (request?.kind !== "execute" || request.tasks.length !== 1 || !task || task.folder) return;
  if (task.task === "jpg-prep" || task.task === "raw-match" || task.task === "resize" || task.task === "rename") return task.task;
}

export function confirmsWholeBridgeFolder(message: string): boolean {
  return /^(?:폴더\s*)?전체(?:로)?\s*(?:진행(?:해\s*줘|해|해주세요)?|해\s*줘|해|좋아|선택)[.!]*$/u.test(message.trim());
}
