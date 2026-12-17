import type { NextRequest } from "next/server";
import { personSelectGroupPhotoFileName, personSelectGroupPhotoPath } from "@/lib/person-select/groupPhotos";
import { getPublicSessionContext, PERSON_SELECT_BUCKET } from "@/lib/person-select/server";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";
export const preferredRegion = ["icn1"];

export async function GET(request: NextRequest, context: { params: Promise<{ eventSlug: string; photoId: string }> }) {
  const { eventSlug, photoId } = await context.params;
  const session = await getPublicSessionContext(request, eventSlug);
  if (!session) return Response.json({ ok: false, error: "다시 로그인해 주세요." }, { status: 401 });
  const fileName = personSelectGroupPhotoFileName(photoId);
  if (fileName) {
    const bucket = getSupabaseAdmin().storage.from(PERSON_SELECT_BUCKET);
    try {
      const { data: ready } = await bucket.exists(personSelectGroupPhotoPath(session.event.id, "thumbnail", photoId));
      if (ready) {
        const { data, error } = await bucket.createSignedUrl(
          personSelectGroupPhotoPath(session.event.id, "original", photoId),
          300,
          { download: fileName },
        );
        if (error) throw error;
        return new Response(null, { status: 302, headers: { Location: data.signedUrl, "Cache-Control": "private, no-store" } });
      }
    } catch {
      return Response.json({ ok: false, error: "사진을 내려받지 못했습니다. 잠시 후 다시 시도해 주세요." }, { status: 503 });
    }
  }
  return Response.json({ ok: false, error: "단체사진을 찾을 수 없습니다." }, { status: 404 });
}
