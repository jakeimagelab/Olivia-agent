import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseAdmin } from "@/lib/supabase";
import { isRemoteJobUuid } from "@/lib/remote-jobs/requestValidation";
import { originalManifestFingerprint, readOriginalManifest } from "../server/originalManifest";
import { resolveOriginalJpgs } from "./resolveOriginalJpgs";

export async function getPersonSelectOriginalPaths(db: SupabaseClient, eventId: string, jpgRoot: string) {
  const files = await readOriginalManifest(db, eventId);
  const paths = await resolveOriginalJpgs(jpgRoot, files);
  return new Map(files.map(({ id }, index) => [id, paths[index]] as const));
}

export async function verifyOriginalFolder(eventId: string, path: string, jpgRoot: string, previewRaw: boolean) {
  if (!isRemoteJobUuid(eventId)) throw new Error("프로젝트를 확인해 주세요.");
  const db = getSupabaseAdmin();
  const files = await readOriginalManifest(db, eventId);
  const paths = await resolveOriginalJpgs(jpgRoot, files);
  const verifiedCount = paths.filter(Boolean).length;
  const result = {
    mode: "person-select-originals", eventId, path, total: files.length, verifiedCount,
    fingerprint: originalManifestFingerprint(files),
  };
  if (!previewRaw || !verifiedCount || verifiedCount !== files.length) return result;
  const { previewRawSelections } = await import("./previewRawSelections");
  const originals = new Map(files.map(({ id }, index) => [id, paths[index]] as const));
  return { ...result, preview: await previewRawSelections(db, eventId, path, jpgRoot, originals) };
}
