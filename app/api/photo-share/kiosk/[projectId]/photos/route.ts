import type { NextRequest } from "next/server";

import { addKioskPhoto } from "@/lib/photo-share/kiosk/manualUpload";
import { kioskAdminResponse, kioskJson, requireKioskProject } from "@/lib/photo-share/kiosk/server";
import { kioskFormData, kioskImageFile } from "@/lib/photo-share/kiosk/validation";

export const runtime = "nodejs";

export function POST(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  return kioskAdminResponse(request, async () => {
    const { projectId } = await params;
    const project = await requireKioskProject("id", projectId);
    const form = await kioskFormData(request);
    const photo = await addKioskPhoto(project, kioskImageFile(form.get("file")));
    return kioskJson({ ok: true, ...photo }, photo.added ? 201 : 200);
  });
}
