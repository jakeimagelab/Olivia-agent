import type { NextRequest } from "next/server";
import { z } from "zod";
import { getKioskPresentation, setKioskPresentation } from "@/lib/photo-share/kiosk/presentation";
import { kioskAdminResponse, kioskJson } from "@/lib/photo-share/kiosk/server";
import { KIOSK_PRESENTATION_MODES } from "@/lib/photo-share/kiosk/types";
import { KioskError } from "@/lib/photo-share/kiosk/validation";
import { readPublicSelectionJson } from "@/lib/select-gallery/publicSelectionValidation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectId: string }> };
const command = z.strictObject({ mode: z.enum(KIOSK_PRESENTATION_MODES) });

export function GET(request: NextRequest, context: Context) {
  return kioskAdminResponse(request, async () => {
    const { projectId } = await context.params;
    return kioskJson({ ok: true, ...await getKioskPresentation("id", projectId) });
  });
}

export function POST(request: NextRequest, context: Context) {
  return kioskAdminResponse(request, async () => {
    const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (contentType !== "application/json") throw new KioskError("JSON 형식의 상영 명령이 필요합니다.", 415);

    const parsed = command.safeParse(await readPublicSelectionJson(request, 1024));
    if (!parsed.success) throw new KioskError("상영 명령을 확인해 주세요.");
    const { projectId } = await context.params;
    return kioskJson({ ok: true, ...await setKioskPresentation(projectId, parsed.data.mode) });
  });
}
