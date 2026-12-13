import { normalizeLoginName } from "@/lib/person-select/folderRules";
import type { KioskPhoto } from "./types";

export type KioskSearchPhoto = KioskPhoto & {
  created_at: string;
  ocr_text: string;
  matched_name: string | null;
};

const CAMERA_FILENAME = /^(?:(.+)_)?_?(?:R[0-9]+[A-Z]+|DSC[FNP]?|IMG|MG|P)_?[0-9]+(?:-EVT)?[.](?:jpe?g|webp)$/iu;

function filenameNames(fileName: string) {
  return CAMERA_FILENAME.exec(fileName)?.[1]?.split("_") ?? [];
}

function withinOneEdit(key: string[], token: string) {
  const candidate = Array.from(token);
  if (Math.abs(candidate.length - key.length) > 1) return false;
  const [shorter, longer] = candidate.length < key.length ? [candidate, key] : [key, candidate];
  let shortIndex = 0;
  let edited = false;
  for (const character of longer) {
    if (character === shorter[shortIndex]) {
      shortIndex++;
    } else {
      if (edited) return false;
      edited = true;
      if (shorter.length === longer.length) shortIndex++;
    }
  }
  return true;
}

function matchPriority(photo: KioskSearchPhoto, key: string, keyCharacters: string[]) {
  if (filenameNames(photo.file_name).some((name) => normalizeLoginName(name) === key)) return 0;
  if (photo.matched_name && normalizeLoginName(photo.matched_name) === key) return 1;
  if (normalizeLoginName(photo.ocr_text).includes(key)) return 2;
  if (keyCharacters.length >= 3) {
    const tokens = photo.ocr_text.normalize("NFC").split(/\s+/u);
    if (tokens.some((token) => withinOneEdit(keyCharacters, token))) return 3;
  }
  return null;
}

export function searchKioskPhotos(photos: KioskSearchPhoto[], name: string): KioskPhoto[] {
  const key = normalizeLoginName(name);
  if (!key) return [];
  const keyCharacters = Array.from(key);
  return photos.flatMap((photo) => {
    const priority = matchPriority(photo, key, keyCharacters);
    return priority === null ? [] : [{ photo, priority, time: Date.parse(photo.created_at) }];
  })
    .sort((left, right) => left.priority - right.priority || right.time - left.time)
    .map(({ photo: { id, file_name, asset_id } }) => ({ id, file_name, asset_id }));
}
