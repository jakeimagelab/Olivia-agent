import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeGallerySourcePath } from "./galleryClassify";
import { PERSON_SELECT_BUCKET, signedImageUrls } from "./server";

const variants = ["original", "preview", "thumbnail"] as const;
type GroupPhotoVariant = (typeof variants)[number];
const keyPattern = /^[a-f0-9]{64}_[A-Za-z0-9_-]{1,320}\.jpg$/;
const pageSize = 1_000;

export type PersonSelectGroupPhoto = {
  id: string;
  fileName: string;
  thumbnailUrl: string;
  previewUrl: string;
  downloadUrl: string;
};

export function personSelectGroupPhotoFileName(id: string) {
  if (!keyPattern.test(id)) return null;
  const fileName = Buffer.from(id.slice(65, -4), "base64url").toString("utf8");
  if (!/^[^/\\\x00-\x1f\x7f]+\.jpe?g$/iu.test(fileName)) return null;
  return fileName;
}

export function personSelectGroupPhotoId(relativePath: string) {
  const path = normalizeGallerySourcePath(relativePath);
  const fileName = path.split("/").at(-1)!;
  const encoded = Buffer.from(fileName).toString("base64url");
  if (encoded.length > 320 || fileName.startsWith(".")) throw new Error("JPG 파일 이름을 확인해 주세요.");
  return createHash("sha256").update(path).digest("hex") + "_" + encoded + ".jpg";
}

function groupPhotoFolder(eventId: string, variant: GroupPhotoVariant) {
  return eventId + "/review-group-photos/" + variant;
}

export function personSelectGroupPhotoPath(eventId: string, variant: GroupPhotoVariant, id: string) {
  return groupPhotoFolder(eventId, variant) + "/" + id;
}

async function listGroupPhotoIds(db: SupabaseClient, eventId: string, variant: GroupPhotoVariant) {
  const bucket = db.storage.from(PERSON_SELECT_BUCKET);
  const ids: string[] = [];
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await bucket.list(groupPhotoFolder(eventId, variant), {
      limit: pageSize, offset, sortBy: { column: "name", order: "asc" },
    });
    if (error) {
      if (("status" in error && error.status === 404) || ("statusCode" in error && error.statusCode === "404")) return ids;
      throw error;
    }
    ids.push(...data.flatMap((entry) => entry.id && keyPattern.test(entry.name) ? [entry.name] : []));
    if (data.length < pageSize) return ids;
  }
}

export async function listPersonSelectGroupPhotoPaths(db: SupabaseClient, eventId: string) {
  const paths = await Promise.all(variants.map(async (variant) =>
    (await listGroupPhotoIds(db, eventId, variant)).map((id) => personSelectGroupPhotoPath(eventId, variant, id)),
  ));
  return paths.flat();
}

export async function loadPersonSelectGroupPhotos(db: SupabaseClient, eventId: string, slug?: string) {
  const ids = await listGroupPhotoIds(db, eventId, "thumbnail");
  const files = ids.flatMap((id) => {
    const fileName = personSelectGroupPhotoFileName(id);
    if (!fileName) return [];
    return [{
      id, fileName,
      thumbnail: personSelectGroupPhotoPath(eventId, "thumbnail", id),
      preview: personSelectGroupPhotoPath(eventId, "preview", id),
    }];
  }).sort((left, right) => left.fileName.localeCompare(right.fileName, "ko", { numeric: true }));
  const urls = await signedImageUrls(files.flatMap((file) => [file.thumbnail, file.preview]), 3_600);
  return files.flatMap((file): PersonSelectGroupPhoto[] => {
    const thumbnailUrl = urls.get(file.thumbnail);
    const previewUrl = urls.get(file.preview);
    if (!thumbnailUrl || !previewUrl) return [];
    return [{
      id: file.id,
      fileName: file.fileName,
      thumbnailUrl,
      previewUrl,
      downloadUrl: slug ? `/api/pick/${encodeURIComponent(slug)}/group-photos/${file.id}` : "",
    }];
  });
}
