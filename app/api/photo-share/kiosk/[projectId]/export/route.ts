import type { NextRequest } from "next/server";
import { buildKioskRequestsWorkbook } from "@/lib/photo-share/kiosk/excel";
import { kioskAdminResponse, listKioskRequests, requireKioskProject } from "@/lib/photo-share/kiosk/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: NextRequest, { params }: { params: Promise<{ projectId: string }> }) {
  return kioskAdminResponse(request, async () => {
    const { projectId } = await params;
    const project = await requireKioskProject("id", projectId);
    const workbook = await buildKioskRequestsWorkbook(await listKioskRequests(project.id));
    return new Response(workbook, {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="' + project.slug + '-requests.xlsx"',
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
