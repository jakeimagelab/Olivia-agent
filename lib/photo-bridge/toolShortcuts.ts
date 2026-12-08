import type { BridgeStandaloneTool } from "./photoToolLink";

export const BRIDGE_TOOL_COMMANDS = [
  { letter: "J", tool: "jpg-prep", label: "JPG 정리" },
  { letter: "S", tool: "select", label: "사진 셀렉" },
  { letter: "C", tool: "classification", label: "분류 검토" },
  { letter: "M", tool: "raw-match", label: "RAW 매칭" },
  { letter: "R", tool: "resize", label: "리사이즈" },
  { letter: "T", tool: "tcut", label: "T컷 정리" },
  { letter: "N", tool: "rename", label: "이름변경" },
  { letter: "P", tool: "retouch", label: "사진 보정" },
  { letter: "G", tool: "gallery-send", label: "고객 셀렉 갤러리로 보내기" },
  { letter: "I", tool: "customer-import", label: "고객 선택 불러오기" },
] as const satisfies ReadonlyArray<{ letter: string; tool: BridgeStandaloneTool | "select"; label: string }>;

export type BridgeToolCommand = (typeof BRIDGE_TOOL_COMMANDS)[number]["tool"];

export function bridgeToolShortcutFromEvent(
  event: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey">,
  popupOpen: boolean,
): BridgeToolCommand | "toggle" | null {
  if (event.altKey) return null;
  if (event.metaKey || event.ctrlKey) return event.code === "KeyK" ? "toggle" : null;
  if (!popupOpen) return null;
  return BRIDGE_TOOL_COMMANDS.find(({ letter }) => event.code === `Key${letter}`)?.tool ?? null;
}
