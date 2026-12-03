import type { NextRequest } from "next/server";
import { galleryDeliveryAccess, galleryPublicEvent, getGalleryContext, loadGalleryPhotos } from "@/lib/person-select/galleryServer";
import { publicSelectionErrorResponse } from "@/lib/select-gallery/publicSelection";

export const dynamic = "force-dynamic";
export const preferredRegion = ["icn1"];

export async function GET(request: NextRequest, { params }: { params: Promise<{ eventSlug: string }> }) {
  try {
    const { eventSlug } = await params;
    const { db, event, person, viewer, displayName, multiOwner } = await getGalleryContext(request, eventSlug, "view");
    const photos = await loadGalleryPhotos(db, event.id, viewer, multiOwner, event.slug);
    return Response.json({
      ok: true,
      event: galleryPublicEvent(event),
      viewer: { displayName },
      role: viewer.role,
      ...photos,
      access: {
        ...galleryDeliveryAccess(event, person, "mine"),
        group: galleryDeliveryAccess(event, person, "group"),
      },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return publicSelectionErrorResponse(error);
  }
}
