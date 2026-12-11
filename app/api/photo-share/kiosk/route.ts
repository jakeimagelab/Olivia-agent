import type { NextRequest } from "next/server";
import { createKioskProject, kioskAdminResponse, kioskJson, listKioskProjects } from "@/lib/photo-share/kiosk/server";
import { kioskFormData } from "@/lib/photo-share/kiosk/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  return kioskAdminResponse(request, async () => kioskJson({ ok: true, projects: await listKioskProjects() }));
}

export function POST(request: NextRequest) {
  return kioskAdminResponse(request, async () => {
    const result = await createKioskProject(await kioskFormData(request));
    return kioskJson({ ok: true, ...result }, 201);
  });
}
