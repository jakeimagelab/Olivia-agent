import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readAllPersonSelectRows } from "../paging";

type ImageRow = { id: string; source_rel_path: string };
type UploadRow = { image_id: string | null; relative_path: string; file_size: number | string };

export function originalManifest(images: ImageRow[], uploads: UploadRow[]) {
  const sizes = new Map<string, number | null>();
  for (const upload of uploads) {
    if (!upload.image_id) continue;
    const key = `${upload.image_id}/${upload.relative_path.normalize("NFC")}`;
    const size = Number(upload.file_size);
    if (!Number.isSafeInteger(size) || size <= 0) continue;
    // A repeat upload may have skipped an existing path. Conflicting sizes cannot identify a moved file.
    sizes.set(key, sizes.has(key) && sizes.get(key) !== size ? null : size);
  }
  return images.map(({ id, source_rel_path: relativePath }) => ({
    id, relativePath, size: sizes.get(`${id}/${relativePath.normalize("NFC")}`) ?? null,
  }));
}

export async function readOriginalManifest(db: SupabaseClient, eventId: string) {
  const [images, uploads] = await Promise.all([
    readAllPersonSelectRows<ImageRow>((from, to) => db.from("person_select_images")
      .select("id,source_rel_path").eq("event_id", eventId).order("id").range(from, to)),
    readAllPersonSelectRows<UploadRow>((from, to) => db.from("person_select_upload_job_files")
      .select("image_id,relative_path,file_size").eq("event_id", eventId).eq("status", "completed")
      .not("image_id", "is", null).order("id").range(from, to)),
  ]);
  return originalManifest(images, uploads);
}

export function originalManifestFingerprint(files: ReturnType<typeof originalManifest>) {
  return createHash("sha256").update(JSON.stringify(files)).digest("hex");
}
