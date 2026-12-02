import type { NextRequest } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { sessionFromRequest } from "./session";
import type { PersonSelectEvent, PersonSelectPerson } from "./types";
import { canAccessImageRecord } from "./core";
import { isIndividualPersonSelectAccessAllowed } from "./projectSettings";
import type { PersonSelectDeliveryMode } from "./gallery";

export const PERSON_SELECT_BUCKET = "person-select";
const PERSON_SELECT_SIGNED_URL_BATCH_SIZE = 1_000;
const PERSON_SELECT_ALLOWED_MIME_TYPES = ["image/jpeg", "application/json"] as const;

export async function ensurePersonSelectBucket() {
  const storage = getSupabaseAdmin().storage;
  const { data } = await storage.getBucket(PERSON_SELECT_BUCKET);
  if (!data) {
    const { error } = await storage.createBucket(PERSON_SELECT_BUCKET, {
      public: false,
      fileSizeLimit: null,
      allowedMimeTypes: [...PERSON_SELECT_ALLOWED_MIME_TYPES],
    });
    if (error && !/already exists/i.test(error.message)) throw error;
  } else {
    const existingMimeTypes = Array.isArray(data.allowed_mime_types) ? data.allowed_mime_types : [];
    const allowedMimeTypes = [...new Set([...existingMimeTypes, ...PERSON_SELECT_ALLOWED_MIME_TYPES])];
    const needsUpdate = data.public === true
      || allowedMimeTypes.length !== existingMimeTypes.length
      || PERSON_SELECT_ALLOWED_MIME_TYPES.some((mimeType) => !existingMimeTypes.includes(mimeType));
    if (!needsUpdate) return;
    const { error } = await storage.updateBucket(PERSON_SELECT_BUCKET, {
      public: false,
      // 버킷별 제한은 프로젝트의 전역 Storage 상한보다 높게 설정할 수 없다.
      // 기존에 검증된 제한을 그대로 보존하고 MIME 설정만 보완한다.
      fileSizeLimit: data.file_size_limit ?? null,
      allowedMimeTypes,
    });
    if (error) throw error;
  }
}

export async function signedImageUrl(path: string, expiresIn = 600) {
  const { data, error } = await getSupabaseAdmin().storage.from(PERSON_SELECT_BUCKET).createSignedUrl(path, expiresIn);
  if (error) throw error;
  return data.signedUrl;
}

export async function signedImageUrls(paths: string[], expiresIn = 600) {
  const uniquePaths = [...new Set(paths.filter(Boolean))];
  if (!uniquePaths.length) return new Map<string, string>();
  const bucket = getSupabaseAdmin().storage.from(PERSON_SELECT_BUCKET);
  const signed = new Map<string, string>();
  for (let offset = 0; offset < uniquePaths.length; offset += PERSON_SELECT_SIGNED_URL_BATCH_SIZE) {
    const batch = uniquePaths.slice(offset, offset + PERSON_SELECT_SIGNED_URL_BATCH_SIZE);
    const { data, error } = await bucket.createSignedUrls(batch, expiresIn);
    if (error) throw error;
    if (!data || data.length !== batch.length) throw new Error("사진 주소를 모두 만들지 못했어요.");
    batch.forEach((path, index) => signed.set(path, data[index]?.signedUrl ?? ""));
  }
  return signed;
}

export async function getPublicSessionContext(
  request: NextRequest,
  slug: string,
  deliveryMode: PersonSelectDeliveryMode = "review",
) {
  const session = sessionFromRequest(request);
  if (!session || session.role !== "attendee") return null;
  const db = getSupabaseAdmin();
  const [{ data: event }, personResult] = await Promise.all([
    db.from("person_select_events").select("*").eq("id", session.eventId).eq("slug", slug).maybeSingle(),
    db.from("person_select_people").select("id,event_id,display_name,login_name,group_label,first_seen_at,last_seen_at,submitted_at,orders,delivery_state,delivery_approved_at,delivery_downloaded_at,delivery_files_purged_at,delivery_retention_extended_until").eq("id", session.personId).eq("event_id", session.eventId).maybeSingle(),
  ]);
  let person = personResult.data as PersonSelectPerson | null;
  if (personResult.error && /delivery_|schema cache|does not exist/i.test(`${personResult.error.message} ${personResult.error.code ?? ""}`)) {
    const fallback = await db.from("person_select_people").select("id,event_id,display_name,login_name,group_label,first_seen_at,last_seen_at,submitted_at,orders").eq("id", session.personId).eq("event_id", session.eventId).maybeSingle();
    if (fallback.error) throw fallback.error;
    person = fallback.data as PersonSelectPerson | null;
  } else if (personResult.error) throw personResult.error;
  if (!event || !person || (event.delivery_mode ?? "review") !== deliveryMode) return null;
  if (deliveryMode === "review" && !isIndividualPersonSelectAccessAllowed(event.access_mode)) return null;
  return { event: event as PersonSelectEvent, person: person as PersonSelectPerson };
}

export async function imageBelongsToPerson(input: {
  imageId: string;
  categoryKey: string;
  eventId: string;
  personId: string;
  groupLabel: string | null;
}) {
  const { data } = await getSupabaseAdmin()
    .from("person_select_images")
    .select("id,event_id,category_key,owner_person_id,owner_group")
    .eq("id", input.imageId)
    .eq("event_id", input.eventId)
    .eq("category_key", input.categoryKey)
    .maybeSingle();
  if (!data) return false;
  return canAccessImageRecord({
    personId: input.personId,
    groupLabel: input.groupLabel,
    categoryKey: input.categoryKey,
    imageOwnerPersonId: data.owner_person_id,
    imageOwnerGroup: data.owner_group,
  });
}
