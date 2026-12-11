import { RAW_PHOTO_EXTENSIONS, SELECTABLE_IMAGE_EXTENSIONS, isHiddenSystemFile } from "@/lib/photo/extensions";

export const BRIDGE_FILE_ACTION = "PHOTO_BRIDGE_FILE_OPERATION";
export const BRIDGE_TRASH_FOLDER = ".olivia-trash";
export const BRIDGE_FILE_ACTION_LIMIT = 10_000;

export type BridgeFileAction = "rename" | "move" | "copy" | "trash";

export type BridgeFileReference = {
  relativePath: string;
  size: number;
  lastModified: number;
};

export type BridgeRemoteFileAction = {
  action: BridgeFileAction;
  source: string;
  files: BridgeFileReference[];
  destination?: string;
  renameStem?: string;
};

export type BridgeFileActionResult = {
  completed: number;
  failures: { name: string; message: string }[];
  trashPath?: string;
};

export const BRIDGE_FILE_ACTION_LABEL = {
  rename: "이름 바꾸기",
  move: "이동",
  copy: "복사",
  trash: "삭제",
} as const;

export function isBridgeActionFile(name: string) {
  const extension = name.split(".").at(-1)?.toLowerCase() ?? "";
  return name.includes(".") && !isHiddenSystemFile(name)
    && (SELECTABLE_IMAGE_EXTENSIONS.has(extension) || RAW_PHOTO_EXTENSIONS.has(extension) || extension === "xmp");
}

export function bridgeRenamedFileName(original: string, stem: string) {
  const normalized = stem.trim().normalize("NFC");
  const name = normalized + original.slice(original.lastIndexOf("."));
  if (!normalized || normalized.startsWith(".") || /[/\\:\u0000-\u001F]/u.test(normalized)
    || new TextEncoder().encode(name).length > 255) {
    throw new Error("새 이름은 숨김 파일 표시나 경로 문자를 뺀 255바이트 이내의 이름이어야 합니다.");
  }
  if (name.normalize("NFC") === original.normalize("NFC")) throw new Error("현재와 다른 이름을 입력해 주세요.");
  return name;
}
