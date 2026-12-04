import type { NextRequest } from "next/server";
import { createDeliveryDownloadUrls, loadGalleryStorageOriginals } from "@/lib/person-select/deliveryServer";
import { galleryDownloadWatermarkPath } from "@/lib/person-select/gallery";
import { DeliveryNasDownloadUnavailableError } from "@/lib/person-select/deliveryNasDownload";
import { galleryDownloadTarget, galleryOriginalUrlLifetime, getGalleryContext, loadGalleryDownloadSelection } from "@/lib/person-select/galleryServer";
import { publicSelectionErrorResponse } from "@/lib/select-gallery/publicSelection";

export const dynamic = "force-dynamic";
export const preferredRegion = ["icn1"];

export async function GET(request: NextRequest, { params }: { params: Promise<{ eventSlug: string }> }) {
  try {
    const { eventSlug } = await params;
    const { db, event, person, viewer, multiOwner } = await getGalleryContext(request, eventSlug, "download");
    const target = galleryDownloadTarget(request.nextUrl.searchParams);
    const { scope, items } = await loadGalleryDownloadSelection(db, event.id, viewer, target, multiOwner);
    const expiresIn = galleryOriginalUrlLifetime(event, person, scope);
    const files = galleryDownloadWatermarkPath(event)
      ? (await loadGalleryStorageOriginals(db, event.id, items)).map(({ item }) => ({
        id: item.id, fileName: item.display_name,
        url: `/api/pick/${encodeURIComponent(eventSlug)}/gallery/files/${item.id}`,
      }))
      : await createDeliveryDownloadUrls(db, {
        eventId: event.id, items, expiresIn, forArchive: "scope" in target && target.scope === "staff",
      });
    if (scope === "mine" && files.length && person && !person.delivery_downloaded_at) {
      const now = new Date().toISOString();
      await db.from("person_select_people").update({ delivery_downloaded_at: now, updated_at: now })
        .eq("id", person.id).eq("event_id", event.id);
    }
    return Response.json({ ok: true, expiresIn, files }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof DeliveryNasDownloadUnavailableError) {
      return Response.json({ ok: false, code: "NAS_REQUIRED", error: error.message }, { status: 503 });
    }
    return publicSelectionErrorResponse(error);
  }
}
