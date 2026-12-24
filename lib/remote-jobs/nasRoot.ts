/** 맥스튜디오에 연결되는 NAS. Workstation·Agentstation(내장 SSD)은 NAS가 아니다. */
export const DEFAULT_NAS_ROOT = "/Volumes/BackUp(RAID)";
export const NAS_DISCONNECTED_MESSAGE = "맥스튜디오에 NAS(BackUp(RAID))가 연결돼 있지 않아요. Finder에서 연결한 뒤 다시 시도해 주세요";

export function configuredNasRoot(): string {
  return (process.env.OLIVIA_NAS_ROOT?.trim() || DEFAULT_NAS_ROOT).replace(/\/+$/u, "");
}

/** `/Volumes/BackUp(RAID)/…`와 앞 빗금이 빠진 `Volumes/BackUp(RAID)/…`를 NAS 경로로 본다. */
export function isNasPath(value: string, root = configuredNasRoot()): boolean {
  const candidate = `/${value.trim().replace(/^\/+/u, "")}/`.normalize("NFC");
  return candidate.startsWith(`${root.normalize("NFC")}/`);
}

/** 작업 요청 안에 NAS에 있는 폴더가 하나라도 있으면 true. 내장 SSD 작업은 NAS가 없어도 막지 않는다. */
export function usesNasPath(value: unknown, matches: (text: string) => boolean = isNasPath): boolean {
  if (typeof value === "string") return matches(value);
  if (Array.isArray(value)) return value.some((item) => usesNasPath(item, matches));
  return Boolean(value) && typeof value === "object" && Object.values(value as object).some((item) => usesNasPath(item, matches));
}
