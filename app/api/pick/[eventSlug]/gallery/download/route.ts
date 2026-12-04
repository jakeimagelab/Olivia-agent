import type { NextRequest } from "next/server";
import { createDeliveryNasDownloadJob, DeliveryNasDownloadUnavailableError, readDeliveryNasDownloadJob } from "@/lib/person-select/deliveryNasDownload";
import { galleryDownloadWatermarkPath } from "@/lib/person-select/gallery";
import { galleryDownloadTarget, galleryOriginalUrlLifetime, getGalleryContext, loadGalleryDownloadSelection } from "@/lib/person-select/galleryServer";
import { isRemoteJobUuid } from "@/lib/remote-jobs/requestValidation";
import { PublicSelectionRequestError, publicSelectionErrorResponse } from "@/lib/select-gallery/publicSelection";

export const dynamic = "force-dynamic";
export const preferredRegion = ["icn1"];

async function handleDownload(request: NextRequest, eventSlug: string, poll: boolean) {
  try {
    const { db, event, person, viewer, multiOwner } = await getGalleryContext(request, eventSlug, "bundle");
    const target = galleryDownloadTarget(request.nextUrl.searchParams);
    const { scope, items } = await loadGalleryDownloadSelection(db, event.id, viewer, target, multiOwner);
    const expiresIn = galleryOriginalUrlLifetime(event, person, scope);
    if (!items.length) throw new PublicSelectionRequestError("받을 사진이 없습니다.", 404);
    const bundle = {
      eventId: event.id,
      personId: scope === "mine" ? person?.id : null,
      title: event.title,
      gallery: {
        scope, deliveryId: "deliveryId" in target ? target.deliveryId : undefined, multiOwner,
        staffCanDownloadPersonal: viewer.role === "staff" && viewer.staffCanDownloadPersonal,
        watermarkLogoPath: galleryDownloadWatermarkPath(event),
      },
    };
    const jobId = request.nextUrl.searchParams.get("jobId");
    if (poll && !isRemoteJobUuid(jobId)) throw new PublicSelectionRequestError("다운로드 작업 ID를 확인해 주세요.", 400);
    const job = poll
      ? await readDeliveryNasDownloadJob(db, bundle, jobId!, expiresIn)
      : await createDeliveryNasDownloadJob(db, bundle);
    if ("downloadUrl" in job && scope === "mine" && person && !person.delivery_downloaded_at) {
      const now = new Date().toISOString();
      await db.from("person_select_people").update({ delivery_downloaded_at: now, updated_at: now })
        .eq("id", person.id).eq("event_id", event.id);
    }
    return Response.json({
      ok: true,
      job: { ...job, ...(job.error ? { error: "원본을 준비하지 못했습니다. 다시 시도하거나 포토클리닉에 요청해 주세요." } : {}) },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof DeliveryNasDownloadUnavailableError) {
      return Response.json({ ok: false, error: error.message }, { status: 503 });
    }
    return publicSelectionErrorResponse(error);
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ eventSlug: string }> }) {
  return handleDownload(request, (await params).eventSlug, false);
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ eventSlug: string }> }) {
  return handleDownload(request, (await params).eventSlug, true);
}
