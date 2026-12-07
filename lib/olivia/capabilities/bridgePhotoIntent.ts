import { isBridgeJpgPreparationIntent } from "./photoClassificationIntent";
import { isBridgeRawMatchIntent } from "./selectMatchIntent";

export type BridgePhotoIntent = "jpg-prep" | "raw-match" | "resize" | "rename";

export function bridgePhotoIntent(message: string): BridgePhotoIntent | undefined {
  const command = message.trim();
  if (isBridgeJpgPreparationIntent(command)) return "jpg-prep";
  if (isBridgeRawMatchIntent(command)) return "raw-match";
  if (/^(?:고른\s*사진(?:을)?\s*)?리사이즈\s*(?:해\s*줘|해\s*주세요|해|하자)[.!]*$/u.test(command)) return "resize";
  if (/^(?:(?:고른\s*사진|사진|파일)\s*)?(?:파일\s*)?이름\s*(?:바꿔\s*줘|바꿔\s*주세요|바꿔|변경해\s*줘|변경해)[.!]*$/u.test(command)) return "rename";
  return undefined;
}

export function confirmsWholeBridgeFolder(message: string): boolean {
  return /^(?:폴더\s*)?전체(?:로)?\s*(?:진행(?:해\s*줘|해|해주세요)?|해\s*줘|해|좋아|선택)[.!]*$/u.test(message.trim());
}
