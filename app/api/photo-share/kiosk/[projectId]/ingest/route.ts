import type { NextRequest } from "next/server";
import { ingestKioskPhoto, kioskJson, kioskResponse, verifyKioskUploadToken } from "@/lib/photo-share/kiosk/server";
import { kioskFormData } from "@/lib/photo-share/kiosk/validation";

export const runtime = "nodejs";

export function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  return kioskResponse(async () => {
    const { projectId } = await params;
    const tokenHash = await verifyKioskUploadToken(projectId, request.headers.get("authorization"));
    const photo = await ingestKioskPhoto(projectId, tokenHash, await kioskFormData(request));
    return kioskJson({ ok: true, photo }, photo.replaced ? 200 : 201);
  });
}
