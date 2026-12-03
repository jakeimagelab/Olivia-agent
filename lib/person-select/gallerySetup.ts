import type { PersonSelectAdminData } from "./adminData";
import {
  galleryPhotoDisplayKind, isPersonSelectDeliveryKind, personSelectGallerySettings,
  PERSON_SELECT_GALLERY_DISPLAY_KINDS, type GalleryPhotoDisplayKind,
} from "./gallery";

const setupSteps = [
  { id: "branding", label: "화면 브랜딩" },
  { id: "attendees", label: "참석자 명단·PIN" },
  { id: "staff", label: "앨러간 직원 PIN" },
  { id: "photos", label: "사진 올리기" },
  { id: "publish", label: "미리보기·공개" },
] as const;

export const GALLERY_SETUP_STEP_COUNT = setupSteps.length;

export function buildPersonSelectGallerySetup({ event, people, gallerySharedPhotos, galleryUnassignedPhotos }: PersonSelectAdminData) {
  const photoCounts = { portrait: 0, closeup: 0, speaker: 0, sketch: 0, group: 0 };
  const displayPhotoCounts = Object.fromEntries(PERSON_SELECT_GALLERY_DISPLAY_KINDS.map((kind) => [kind, 0])) as Record<GalleryPhotoDisplayKind, number>;
  const photoIds = new Set<string>();
  const photos = [...(gallerySharedPhotos ?? []), ...(galleryUnassignedPhotos ?? []), ...people.flatMap((person) => person.deliveries ?? [])];
  for (const photo of photos) {
    if (!isPersonSelectDeliveryKind(photo.delivery_kind) || photoIds.has(photo.id)) continue;
    photoIds.add(photo.id);
    photoCounts[photo.delivery_kind] += 1;
    displayPhotoCounts[galleryPhotoDisplayKind(photo.delivery_kind, photo.source_path, photo.display_name, event.slug)] += 1;
  }

  const brand = personSelectGallerySettings(event.brand_settings, event.slug);
  const completed = {
    branding: Boolean(brand.keyVisualUrl && brand.eventDateText && brand.placeText),
    attendees: people.length > 0,
    staff: event.staff_pin_configured === true,
    photos: photoIds.size > 0,
    publish: Boolean(event.delivery_published_at),
  };
  const steps = setupSteps.map((step) => ({ ...step, complete: completed[step.id] }));
  return {
    steps,
    completedCount: steps.filter((step) => step.complete).length,
    missing: steps.filter((step) => step.id !== "publish" && !step.complete).map((step) => step.label),
    attendeeCount: people.length,
    photoCount: photoIds.size,
    photoCounts,
    displayPhotoCounts,
  };
}

export type PersonSelectGallerySetup = ReturnType<typeof buildPersonSelectGallerySetup>;
