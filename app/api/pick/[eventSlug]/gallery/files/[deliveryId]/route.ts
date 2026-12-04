import type { NextRequest } from "next/server";
import { loadGalleryStorageOriginals } from "@/lib/person-select/deliveryServer";
import { galleryDownloadWatermarkPath } from "@/lib/person-select/gallery";
import { galleryWatermarkedJpeg, loadGalleryDownloadLogo } from "@/lib/person-select/galleryDownloadWatermark";
import { galleryOriginalUrlLifetime, getGalleryContext, loadGalleryDownloadSelection } from "@/lib/person-select/galleryServer";
import { PERSON_SELECT_BUCKET } from "@/lib/person-select/server";
import { isRemoteJobUuid } from "@/lib/remote-jobs/requestValidation";
import { PublicSelectionRequestError, publicSelectionErrorResponse } from "@/lib/select-gallery/publicSelection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = ["icn1"];

export async function GET(request: NextRequest, { params }: { params: Promise<{ eventSlug: string; deliveryId: string }> }) {
  try {
    const { eventSlug, deliveryId } = await params;
    const { db, event, person, viewer, multiOwner } = await getGalleryContext(request, eventSlug, "file");
    if (!isRemoteJobUuid(deliveryId)) throw new PublicSelectionRequestError("받을 사진을 확인해 주세요.", 400);
    const { scope, items } = await loadGalleryDownloadSelection(db, event.id, viewer, { deliveryId }, multiOwner);
    galleryOriginalUrlLifetime(event, person, scope);
    const logoPath = galleryDownloadWatermarkPath(event);
    if (!logoPath) throw new PublicSelectionRequestError("다운로드 설정이 변경되었어요. 사진을 다시 받아 주세요.", 409);
    const [{ storagePath, item }] = await loadGalleryStorageOriginals(db, event.id, items);
    const [original, logo] = await Promise.all([
      db.storage.from(PERSON_SELECT_BUCKET).download(storagePath),
      loadGalleryDownloadLogo(db, logoPath),
    ]);
    if (original.error || !original.data) throw new PublicSelectionRequestError("사진 원본을 불러오지 못했습니다.", 404);
    const jpeg = await galleryWatermarkedJpeg(Buffer.from(await original.data.arrayBuffer()), logo);
    const fileName = encodeURIComponent(item.display_name).replace(/[!'()*]/gu, (character) => `%${character.charCodeAt(0).toString(16)}`);
    const bytes = new Uint8Array(await jpeg.toBuffer());
    let offset = 0;
    const content = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        const end = Math.min(offset + 256 * 1024, bytes.length);
        controller.enqueue(bytes.subarray(offset, end));
        offset = end;
        if (end === bytes.length) controller.close();
      },
    });
    return new Response(content, {
      headers: {
        "Content-Type": "image/jpeg", "Content-Disposition": `attachment; filename="photo.jpg"; filename*=UTF-8''${fileName}`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    return publicSelectionErrorResponse(error);
  }
}
