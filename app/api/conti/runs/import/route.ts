import { NextRequest, NextResponse } from "next/server";
import { documentLinkErrorResponse, resolveProjectDocumentLink } from "@/lib/clients/documentLinking";
import { getSupabaseAdmin } from "@/lib/supabase";
import { importCanonicalConti } from "@/lib/conti/canonicalService";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  try {
    if (!Array.isArray(body.conti) || !body.conti.length) return NextResponse.json({ ok: false, error: "가져올 콘티 장면이 없습니다." }, { status: 400 });
    const hospitalName = body.hospitalName || (typeof body.title === "string" ? body.title.replace(/\s*(?:촬영\s*)?콘티\s*$/, "") : "");
    const link = await resolveProjectDocumentLink(getSupabaseAdmin(), {
      hospitalName, requestedClientId: body.hospitalId, requestedRunId: body.workflowRunId,
    });
    return NextResponse.json(await importCanonicalConti({
      hospitalId: link.clientId,
      hospitalName,
      workflowRunId: link.workflowRunId,
      title: body.title,
      conti: body.conti,
      checklist: body.checklist,
      schedule: body.schedule,
    }));
  } catch (error) {
    return documentLinkErrorResponse(error) ?? NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "콘티 가져오기에 실패했습니다." }, { status: 500 });
  }
}
