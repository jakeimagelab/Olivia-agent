import { normalizeDeliveryPersonName, resolveDeliveryOwner, type DeliveryLinkInput, type DeliveryLinkPerson } from "./deliveries";

export const PERSON_SELECT_GALLERY_PERSONAL_KINDS = ["portrait", "closeup"] as const;
export const PERSON_SELECT_GALLERY_SHARED_KINDS = ["group", "speaker", "sketch"] as const;
export const PERSON_SELECT_GALLERY_KINDS = [...PERSON_SELECT_GALLERY_PERSONAL_KINDS, ...PERSON_SELECT_GALLERY_SHARED_KINDS] as const;
export const DEFAULT_GALLERY_STAFF_LABEL = "선택";
export const GALLERY_STAFF_NAME = "앨러간";
export const GALLERY_STAFF_LABEL_MAX_LENGTH = 100;

export type PersonSelectDeliveryMode = "review" | "gallery";
export type PersonSelectDeliveryKind = typeof PERSON_SELECT_GALLERY_KINDS[number];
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
};

export type PersonSelectGallerySettings = PersonSelectGalleryBrand & {
  pinMode?: PersonSelectGalleryPinMode;
  previewWatermark?: boolean;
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

export function canViewGalleryPhoto(photo: GalleryOwnedPhoto, viewer: GalleryViewer) {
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
    return photo.delivery_kind === "sketch" && photo.is_staff_label === true ? "staff" : null;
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
    previewWatermark: value.previewWatermark === true,
    staffCanDownloadPersonal: value.staffCanDownloadPersonal === true,
  };
}

export function publicGalleryBrand(input: unknown, slug: string): PersonSelectGalleryBrand {
  const { logoUrl, keyVisualUrl, accentColor, tagline, eventDateText, placeText, footerText } = personSelectGallerySettings(input, slug);
  return { logoUrl, keyVisualUrl, accentColor, tagline, eventDateText, placeText, footerText };
}
