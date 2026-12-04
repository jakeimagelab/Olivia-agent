import { normalizeDeliveryPersonName, resolveDeliveryOwner, type DeliveryLinkInput, type DeliveryLinkPerson } from "./deliveries";

export const PERSON_SELECT_GALLERY_PERSONAL_KINDS = ["portrait", "closeup"] as const;
export const PERSON_SELECT_GALLERY_SHARED_KINDS = ["group", "speaker", "sketch"] as const;
export const PERSON_SELECT_GALLERY_KINDS = [...PERSON_SELECT_GALLERY_PERSONAL_KINDS, ...PERSON_SELECT_GALLERY_SHARED_KINDS] as const;
export const GALLERY_STAFF_PHOTO_ZONE = "staff-photozone";
export const PERSON_SELECT_GALLERY_SHARED_DISPLAY_KINDS = [GALLERY_STAFF_PHOTO_ZONE, ...PERSON_SELECT_GALLERY_SHARED_KINDS] as const;
export const PERSON_SELECT_GALLERY_DISPLAY_KINDS = ["portrait", GALLERY_STAFF_PHOTO_ZONE, "closeup", ...PERSON_SELECT_GALLERY_SHARED_KINDS] as const;
export const DEFAULT_GALLERY_STAFF_LABEL = "선택";
export const GALLERY_STAFF_NAME = "앨러간";
export const GALLERY_STAFF_LABEL_MAX_LENGTH = 100;

export type PersonSelectDeliveryMode = "review" | "gallery";
export type PersonSelectDeliveryKind = typeof PERSON_SELECT_GALLERY_KINDS[number];
export type GalleryPhotoDisplayKind = typeof PERSON_SELECT_GALLERY_DISPLAY_KINDS[number];
export type PersonSelectGalleryScope = "mine" | "group";
export type GalleryDownloadScope = PersonSelectGalleryScope | "staff";
export type GalleryViewer = { role: "attendee"; personId: string } | { role: "staff"; staffCanDownloadPersonal?: boolean };
export type PersonSelectGalleryPinMode = "phone" | "random";

export type PersonSelectGalleryBrand = {
  logoUrl?: string;
  keyVisualUrl?: string;
  accentColor?: string;
  tagline?: string;
  eventDateText?: string;
  placeText?: string;
  footerText?: string;
  downloadWatermark?: boolean;
};

export type PersonSelectGallerySettings = PersonSelectGalleryBrand & {
  pinMode?: PersonSelectGalleryPinMode;
  staffCanDownloadPersonal?: boolean;
};

export type GalleryPersonalGroup = { personId: string; displayName: string; hospitalName: string | null; photoIds: string[] };

export const PERSON_SELECT_GALLERY_KIND_LABELS: Record<PersonSelectDeliveryKind, string> = {
  portrait: "포토존",
  closeup: "클로즈업",
  group: "단체사진",
  speaker: "강연",
  sketch: "스케치",
};

export const PERSON_SELECT_GALLERY_DISPLAY_LABELS: Record<GalleryPhotoDisplayKind, string> = {
  ...PERSON_SELECT_GALLERY_KIND_LABELS,
  closeup: "개인 스케치",
  [GALLERY_STAFF_PHOTO_ZONE]: "포토존(앨러간)",
};

const galleryPhotoFolder = /^(?:\d+\.\s*)?(?:포토존(?:\([^)]+\))?|스케치)$/u;
const galleryFolderCollator = new Intl.Collator("ko-KR", { numeric: true, sensitivity: "base" });

// 앨러간 INFINITY에서 미리보기로 확인한 객석·현장 컷의 원본 파일 번호.
const infinityLectureSketches = new Map<string, ReadonlySet<number>>([
  ["4. Lecture1_AI", new Set([
    243, 244, 245, 246, 247, 248, 249, 250, 251, 252, 253, 255, 258, 262,
    263, 264, 265, 272, 273, 274, 277, 278, 279, 280, 287, 288, 289, 295,
  ])],
  ["5. Lecture2_AI_Practice_이승주원장", new Set([300, 302, 303, 309, 310, 311, 313, 316, 317, 319])],
]);

export function isGalleryStaffPhotoZone(folders: readonly string[]) {
  return folders.some((folder) => folder.includes("포토존(앨러간)"));
}

function gallerySourceFolders(sourcePath: string | null | undefined) {
  return sourcePath?.normalize("NFC").split("/").slice(0, -1).map((folder) => folder.trim()) ?? [];
}

export function galleryPhotoDisplayKind(
  kind: PersonSelectDeliveryKind, sourcePath?: string | null, fileName?: string, eventSlug?: string,
): GalleryPhotoDisplayKind {
  const folders = gallerySourceFolders(sourcePath);
  if (kind === "speaker" && eventSlug === "aa-infinity-photo") {
    const reviewed = infinityLectureSketches.get(folders.at(-1) ?? "");
    const originalName = sourcePath?.split("/").at(-1) ?? fileName ?? "";
    const captureNumber = /(?:^|_)AA_Infinity_skc_(\d+)\.jpe?g$/iu.exec(originalName)?.[1];
    if (captureNumber && reviewed?.has(Number(captureNumber))) return "sketch";
  }
  if (kind === "sketch" && isGalleryStaffPhotoZone(folders)) return GALLERY_STAFF_PHOTO_ZONE;
  if (kind === "closeup") {
    const photoArea = folders.find((folder) => galleryPhotoFolder.test(folder));
    if (photoArea?.includes("포토존") || (!photoArea && /(?:^|_)AA_Infinity_ptz_/iu.test(fileName ?? ""))) return "portrait";
  }
  return kind;
}

export function galleryPhotoFolderSortKey(fileName: string, sourcePath?: string | null) {
  const folders = gallerySourceFolders(sourcePath);
  const start = folders.findIndex((folder) => galleryPhotoFolder.test(folder) || /^\d+\./u.test(folder));
  const name = fileName.normalize("NFC");
  const captureName = /(?:^|_)(AA_.+)$/iu.exec(name)?.[1] ?? name;
  return [...folders.slice(start < 0 ? 1 : start), captureName].join("/");
}

export function compareGalleryFolderSortKeys(left: string, right: string) {
  return galleryFolderCollator.compare(left, right);
}

export function isPersonSelectDeliveryKind(value: unknown): value is PersonSelectDeliveryKind {
  return typeof value === "string" && PERSON_SELECT_GALLERY_KINDS.some((kind) => kind === value);
}

export function isGalleryPersonalKind(kind: unknown) {
  return kind === "portrait" || kind === "closeup";
}

export function isGallerySharedKind(kind: unknown) {
  return kind === "group" || kind === "speaker" || kind === "sketch";
}

export function isGalleryPublished(event: { delivery_mode?: string; delivery_published_at?: string | null }, now = Date.now()) {
  const published = event.delivery_published_at ? Date.parse(event.delivery_published_at) : Number.NaN;
  return event.delivery_mode === "gallery" && Number.isFinite(published) && published <= now;
}

export function galleryRetentionExtension(eventUntil?: string | null, personUntil?: string | null) {
  return personUntil && (!eventUntil || Date.parse(personUntil) > Date.parse(eventUntil)) ? personUntil : eventUntil;
}

export function galleryPhotoStoragePath(eventId: string, deliveryId: string, version: number, variant: "preview" | "original") {
  return `${eventId}/deliveries/${deliveryId}/v${version}/${variant}.jpg`;
}

export type GalleryOwnerRow = {
  person_id: string;
  person?: { display_name: string } | null;
};

type GalleryOwnedPhoto = {
  delivery_kind?: unknown;
  person_id: string | null;
  source_path?: string | null;
  is_staff_label?: boolean;
  owners?: GalleryOwnerRow[];
};

export function galleryPhotoOwnerIds(photo: Pick<GalleryOwnedPhoto, "person_id" | "source_path" | "owners">) {
  if (photo.source_path || photo.owners?.length) return photo.owners?.map((owner) => owner.person_id) ?? [];
  return photo.person_id ? [photo.person_id] : [];
}

export function isGalleryUnassignedPhoto(photo: GalleryOwnedPhoto) {
  return photo.delivery_kind === "portrait" && galleryPhotoOwnerIds(photo).length === 0;
}

export function isGalleryStaffOnlyPhoto(photo: Pick<GalleryOwnedPhoto, "is_staff_label" | "source_path">) {
  return photo.is_staff_label === true || isGalleryStaffPhotoZone(gallerySourceFolders(photo.source_path));
}

export function canViewGalleryPhoto(photo: GalleryOwnedPhoto, viewer: GalleryViewer) {
  if (viewer.role === "attendee" && isGalleryStaffOnlyPhoto(photo)) return false;
  if (isGalleryPersonalKind(photo.delivery_kind)) {
    return viewer.role === "staff" || galleryPhotoOwnerIds(photo).includes(viewer.personId);
  }
  return isGallerySharedKind(photo.delivery_kind) && (photo.person_id === null || Boolean(photo.source_path));
}

export function galleryPhotoDownloadScope(photo: GalleryOwnedPhoto, viewer: GalleryViewer): GalleryDownloadScope | null {
  if (!canViewGalleryPhoto(photo, viewer)) return null;
  if (photo.delivery_kind === "group") return "group";
  if (viewer.role === "staff") {
    if (isGalleryPersonalKind(photo.delivery_kind)) return viewer.staffCanDownloadPersonal === true ? "staff" : null;
    return "staff";
  }
  if (isGalleryPersonalKind(photo.delivery_kind)) return "mine";
  return photo.delivery_kind === "speaker" && galleryPhotoOwnerIds(photo).includes(viewer.personId) ? "mine" : null;
}

export function canDownloadGalleryPhoto(photo: GalleryOwnedPhoto, viewer: GalleryViewer) {
  return galleryPhotoDownloadScope(photo, viewer) !== null;
}

export function resolveGalleryDeliveryOwner(input: DeliveryLinkInput, people: readonly DeliveryLinkPerson[]) {
  // A duplicated name needs an explicit assignment. Other names still use the standard filename/folder matcher.
  const byName = new Map<string, DeliveryLinkPerson | null>();
  for (const person of people) {
    const name = normalizeDeliveryPersonName(person.displayName);
    byName.set(name, byName.has(name) ? null : person);
  }
  return resolveDeliveryOwner(input, [...byName.values()].filter((person) => person !== null), []);
}

function galleryBrandImageUrl(value: unknown, slug: string, asset: "logo" | "key-visual") {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  const prefix = `/api/pick/${encodeURIComponent(slug)}/gallery/brand/${asset}/`;
  if (value.startsWith(prefix) && /^[\da-f]{32}$/iu.test(value.slice(prefix.length))) return value;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function personSelectGallerySettings(input: unknown, slug: string): PersonSelectGallerySettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const value = input as Record<string, unknown>;
  const text = (key: string, limit: number) => typeof value[key] === "string" ? value[key].trim().slice(0, limit) : undefined;
  return {
    logoUrl: galleryBrandImageUrl(value.logoUrl, slug, "logo"),
    keyVisualUrl: galleryBrandImageUrl(value.keyVisualUrl, slug, "key-visual"),
    accentColor: typeof value.accentColor === "string" && /^#[\da-f]{6}$/iu.test(value.accentColor) ? value.accentColor : undefined,
    tagline: text("tagline", 200),
    eventDateText: text("eventDateText", 80),
    placeText: text("placeText", 80),
    footerText: text("footerText", 160),
    pinMode: value.pinMode === "phone" ? "phone" : "random",
    downloadWatermark: value.downloadWatermark === true,
    staffCanDownloadPersonal: value.staffCanDownloadPersonal === true,
  };
}

export function galleryUploadedLogoId(logoUrl: string | undefined, slug: string) {
  const prefix = `/api/pick/${encodeURIComponent(slug)}/gallery/brand/logo/`;
  if (!logoUrl?.startsWith(prefix)) return undefined;
  const id = logoUrl.slice(prefix.length);
  return /^[\da-f]{32}$/iu.test(id) ? id : undefined;
}

export function publicGalleryBrand(input: unknown, slug: string): PersonSelectGalleryBrand {
  const { logoUrl, keyVisualUrl, accentColor, tagline, eventDateText, placeText, footerText, downloadWatermark } = personSelectGallerySettings(input, slug);
  return {
    logoUrl, keyVisualUrl, accentColor, tagline, eventDateText, placeText, footerText,
    ...(downloadWatermark && galleryUploadedLogoId(logoUrl, slug) ? { downloadWatermark: true } : {}),
  };
}

export function galleryDownloadWatermarkPath(event: { id: string; slug: string; brand_settings?: unknown }) {
  const brand = publicGalleryBrand(event.brand_settings, event.slug);
  const assetId = brand.downloadWatermark && galleryUploadedLogoId(brand.logoUrl, event.slug);
  return assetId ? `${event.id}/gallery-brand/logo/${assetId}.jpg` : undefined;
}
