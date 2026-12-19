import type { SupabaseClient } from "@supabase/supabase-js";
import { resolvePersonSelectSourcePath } from "../sourceRoots";
import { resolvePersonSelectRawMatchPathPlan } from "../rawMatchPath";
import { indexPersonSelectRawFiles, personSelectRawBasename } from "./rawFileIndex";
import { createPersonSelectCaptureTimeCache, readPersonSelectCaptureTime, resolvePersonSelectRawCandidate } from "./rawMatchCandidateResolution";
import { loadPersonSelectRawMatchTargets } from "./rawMatchTargets";

// Read-only diagnostic. Use the same EXIF and ambiguity checks as the copy and mark runner.
export async function previewRawSelections(
  db: SupabaseClient, eventId: string, path: string, jpgRoot: string, originals: Map<string, string | null>,
) {
  const { data: event, error } = await db.from("person_select_events").select("access_mode,customer_view_mode")
    .eq("id", eventId).single();
  if (error || !event) throw new Error("프로젝트 선택 정보를 확인하지 못했습니다.");
  const { shootingPath } = resolvePersonSelectRawMatchPathPlan(path);
  const shooting = await resolvePersonSelectSourcePath(shootingPath);
  const [index, { targets }] = await Promise.all([
    indexPersonSelectRawFiles(shooting.canonicalPath),
    loadPersonSelectRawMatchTargets({
      db, eventId, accessMode: event.access_mode, binarySelection: event.customer_view_mode !== "bridge", source: "current",
    }),
  ]);
  const captureFor = createPersonSelectCaptureTimeCache(readPersonSelectCaptureTime);
  const counts: Record<string, number> = {};
  for (const target of targets) {
    const sourceRelPath = originals.get(target.id);
    const resolution = sourceRelPath && await resolvePersonSelectRawCandidate({
      choice: { ...target, sourceRelPath }, jpgRoot, captureFor,
      rawCandidates: index.get(personSelectRawBasename(target.originalFileName)) ?? [],
    });
    const status = resolution ? resolution.status : "jpg_missing";
    counts[status] = (counts[status] ?? 0) + 1;
  }
  return { total: targets.length, counts };
}
