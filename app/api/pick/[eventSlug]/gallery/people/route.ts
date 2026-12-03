import type { NextRequest } from "next/server";
import { getGalleryContext, loadStaffGalleryPeoplePhotos } from "@/lib/person-select/galleryServer";
import { isRemoteJobUuid } from "@/lib/remote-jobs/requestValidation";
import { PublicSelectionRequestError, publicSelectionErrorResponse } from "@/lib/select-gallery/publicSelection";

export const dynamic = "force-dynamic";
export const preferredRegion = ["icn1"];

export async function GET(request: NextRequest, { params }: { params: Promise<{ eventSlug: string }> }) {
  try {
    const { eventSlug } = await params;
    const { db, event, viewer, multiOwner } = await getGalleryContext(request, eventSlug, "people");
    const { searchParams } = request.nextUrl;
    const q = searchParams.get("q");
    const personId = searchParams.get("personId");
    const target = personId === null && q !== null ? { q } : q === null && isRemoteJobUuid(personId) ? { personId } : null;
    if (!target) throw new PublicSelectionRequestError("검색어 또는 참석자를 선택해 주세요.", 400);

    const result = await loadStaffGalleryPeoplePhotos(db, event.id, viewer, target, multiOwner, event.slug);
    return Response.json({ ok: true, ...result }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return publicSelectionErrorResponse(error);
  }
}
