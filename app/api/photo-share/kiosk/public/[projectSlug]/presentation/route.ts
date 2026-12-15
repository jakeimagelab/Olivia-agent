import type { NextRequest } from "next/server";
import { getKioskPresentation } from "@/lib/photo-share/kiosk/presentation";
import { kioskJson, kioskResponse } from "@/lib/photo-share/kiosk/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ projectSlug: string }> };

export function GET(_request: NextRequest, context: Context) {
  return kioskResponse(async () => {
    const { projectSlug } = await context.params;
    return kioskJson({ ok: true, ...await getKioskPresentation("slug", projectSlug) });
  });
}
