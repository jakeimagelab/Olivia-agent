import { DOMParser } from "@xmldom/xmldom";
import { deliveryNamePrefix } from "./deliveries";
import {
  DEFAULT_GALLERY_STAFF_LABEL, galleryPhotoDisplayKind, isGalleryStaffPhotoZone,
  PERSON_SELECT_GALLERY_DISPLAY_KINDS, PERSON_SELECT_GALLERY_KINDS, type GalleryPhotoDisplayKind, type PersonSelectDeliveryKind,
} from "./gallery";

const xmpNamespace = "http://ns.adobe.com/xap/1.0/";
const xmpHeader = new TextEncoder().encode(`${xmpNamespace}\0`);
const uploadNumberSuffix = /\d+$/u;

export function normalizeGallerySourcePath(value: string) {
  const path = value.normalize("NFC");
  if (!path || path.length > 1_000 || /[\\\u0000-\u001f\u007f]/u.test(path)
    || path.split("/").some((part) => !part.trim() || part === "." || part === "..")
    || !/\.jpe?g$/iu.test(path)) {
    throw new Error("JPG 사진의 상대경로를 확인해 주세요.");
  }
  return path;
}

export function normalizeGalleryOwnerName(value: string) {
  return value.normalize("NFC").replace(/\s+/gu, "").toLocaleLowerCase("ko-KR");
}

export function galleryOwnerNames(fileName: string) {
  const tokens = fileName.normalize("NFC").replace(/\.jpe?g$/iu, "").split("_");
  const boundary = tokens.findIndex((token, index) => /^AA$/iu.test(token) && index < tokens.length - 1);
  if (boundary < 1) return [];
  return [...new Map(tokens.slice(0, boundary).map((token) => token.trim()).filter(Boolean)
    .map((name) => [normalizeGalleryOwnerName(name), name])).values()];
}

function labelFromXmp(packet: Uint8Array) {
  try {
    const xml = new TextDecoder().decode(packet).replace(/\0+$/u, "");
    const document = new DOMParser({ onError: () => {} }).parseFromString(xml, "application/xml");
    const element = document.getElementsByTagNameNS(xmpNamespace, "Label").item(0);
    if (element?.textContent?.trim()) return element.textContent.trim().normalize("NFC");
    for (const node of Array.from(document.getElementsByTagName("*"))) {
      const label = node.getAttributeNS(xmpNamespace, "Label")?.trim();
      if (label) return label.normalize("NFC");
    }
  } catch {
    // 손상되거나 읽을 수 없는 XMP는 직원 다운로드 권한을 부여하지 않는다.
  }
  return null;
}

export function inspectGalleryJpeg(bytes: Uint8Array) {
  if (bytes.length < 2 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return { isJpeg: false, complete: true, xmpLabel: null };
  }
  let xmpLabel: string | null = null;
  for (let offset = 2; offset + 1 < bytes.length;) {
    const marker = bytes[offset + 1];
    if (bytes[offset] !== 0xff || marker === 0xda || marker === 0xd9) {
      return { isJpeg: true, complete: true, xmpLabel };
    }
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    if (offset + 4 > bytes.length) break;
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) break;
    const start = offset + 4;
    if (marker === 0xe1 && end - start >= xmpHeader.length
      && xmpHeader.every((byte, index) => bytes[start + index] === byte)) {
      xmpLabel ??= labelFromXmp(bytes.subarray(start + xmpHeader.length, end));
    }
    offset = end;
  }
  return { isJpeg: true, complete: false, xmpLabel };
}

export function classifyGalleryPhotoLabel(relativePath: string, xmpLabel: string | null, staffLabel = DEFAULT_GALLERY_STAFF_LABEL) {
  const segments = normalizeGallerySourcePath(relativePath).split("/");
  const ownerNames = galleryOwnerNames(segments.pop()!);
  const folders = segments.map((segment) => segment.trim());
  const staffPhotoZone = isGalleryStaffPhotoZone(folders);
  const label = xmpLabel?.trim().normalize("NFC") || null;
  let kind: PersonSelectDeliveryKind;
  if (folders.some((folder) => /^9\.\s*Group(?:$|[\s_-])/iu.test(folder))) kind = "group";
  else if (folders.some((folder) => folder.includes("포토존(원장)"))) kind = "portrait";
  else if (staffPhotoZone) kind = "sketch";
  else if (folders.some((folder) => /Lecture/iu.test(folder))) kind = "speaker";
  else kind = ownerNames.length ? "closeup" : "sketch";
  return { kind, ownerNames, unassigned: kind === "portrait" && ownerNames.length === 0, isStaffLabel: (kind === "sketch" && staffPhotoZone)
    || (label !== null && label === staffLabel.trim().normalize("NFC")), xmpLabel: label };
}

export function classifyGalleryPhoto(relativePath: string, bytes: Uint8Array, staffLabel?: string) {
  return classifyGalleryPhotoLabel(relativePath, inspectGalleryJpeg(bytes).xmpLabel, staffLabel);
}

export type GalleryRosterPerson = { id: string; displayName: string };
export type GalleryImportItem = ReturnType<typeof classifyGalleryPhoto> & {
  sourcePath: string;
  owners: GalleryRosterPerson[];
  unmatchedNames: string[];
  heldReason: string | null;
};

export function galleryRosterNameIndex(people: readonly GalleryRosterPerson[]) {
  const index = new Map<string, GalleryRosterPerson | null>();
  for (const person of people) {
    const name = normalizeGalleryOwnerName(person.displayName);
    if (name) index.set(name, index.has(name) ? null : person);
  }
  return index;
}

function galleryRosterOwner(name: string, people: ReadonlyMap<string, GalleryRosterPerson | null>) {
  const key = normalizeGalleryOwnerName(name);
  const exact = people.get(key);
  if (exact !== undefined) return exact;
  return people.get(key.replace(uploadNumberSuffix, ""));
}

export function planGalleryImportItem(
  relativePath: string,
  classification: ReturnType<typeof classifyGalleryPhoto>,
  people: ReadonlyMap<string, GalleryRosterPerson | null>,
): GalleryImportItem {
  const sourcePath = normalizeGallerySourcePath(relativePath);
  const folders = sourcePath.split("/");
  const fileName = folders.pop()!;
  const prefix = deliveryNamePrefix(fileName);
  const numberedName = classification.ownerNames.length === 0 && classification.kind !== "group" && !isGalleryStaffPhotoZone(folders)
    && uploadNumberSuffix.test(normalizeGalleryOwnerName(prefix)) && galleryRosterOwner(prefix, people) !== undefined
    ? prefix : null;
  const ownerNames = numberedName ? [numberedName] : classification.ownerNames;
  const kind = numberedName && classification.kind === "sketch" ? "closeup" : classification.kind;
  const owners = new Map<string, GalleryRosterPerson>();
  const unmatchedNames: string[] = [];
  for (const name of ownerNames) {
    const person = galleryRosterOwner(name, people);
    if (person) owners.set(person.id, person);
    else unmatchedNames.push(name);
  }
  const heldReason = unmatchedNames.length && (kind === "portrait" || (kind === "closeup" && !owners.size))
    ? "명단에서 배정할 사람을 찾지 못했습니다."
    : null;
  return {
    ...classification, sourcePath, kind, ownerNames, unassigned: kind === "portrait" && !ownerNames.length,
    owners: [...owners.values()], unmatchedNames, heldReason,
  };
}

export function galleryImportItemSignature(item: GalleryImportItem) {
  return JSON.stringify([item.kind, item.owners.map((person) => person.id), item.unmatchedNames, item.isStaffLabel, item.xmpLabel]);
}

export function summarizeGalleryImport(items: readonly GalleryImportItem[], eventSlug?: string) {
  const byKind = Object.fromEntries(PERSON_SELECT_GALLERY_KINDS.map((kind) => [kind, 0])) as Record<PersonSelectDeliveryKind, number>;
  const byDisplayKind = Object.fromEntries(PERSON_SELECT_GALLERY_DISPLAY_KINDS.map((kind) => [kind, 0])) as Record<GalleryPhotoDisplayKind, number>;
  const byPerson = new Map<string, GalleryRosterPerson & { count: number }>();
  const unmatchedNames = new Set<string>();
  const held: { sourcePath: string; reason: string }[] = [];
  let unassignedCount = 0;
  for (const item of items) {
    for (const name of item.unmatchedNames) unmatchedNames.add(name);
    if (item.heldReason) { held.push({ sourcePath: item.sourcePath, reason: item.heldReason }); continue; }
    byKind[item.kind] += 1;
    byDisplayKind[galleryPhotoDisplayKind(item.kind, item.sourcePath, item.sourcePath.split("/").at(-1), eventSlug)] += 1;
    if (item.unassigned) unassignedCount += 1;
    for (const owner of item.owners) {
      byPerson.set(owner.id, { ...owner, count: (byPerson.get(owner.id)?.count ?? 0) + 1 });
    }
  }
  return {
    fileCount: items.length,
    readyCount: items.length - held.length,
    unassignedCount,
    byKind,
    byDisplayKind,
    byPerson: [...byPerson.values()].sort((a, b) => a.displayName.localeCompare(b.displayName, "ko")),
    unmatchedNames: [...unmatchedNames].sort((a, b) => a.localeCompare(b, "ko")),
    held,
  };
}
