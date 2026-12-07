import { NextRequest, NextResponse } from "next/server";
import { documentLinkErrorResponse, isLinkableDocumentTable, linkUnassignedProjectDocument } from "@/lib/clients/documentLinking";
import { syncAfterDocumentSave } from "@/lib/clients/documentWorkflow";
import { isAdminSession } from "@/lib/passkey";
import { isPcrmUuid } from "@/lib/pcrm/validation";
import { getSupabaseAdmin } from "@/lib/supabase";

export const runtime = "nodejs";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isAdminSession(request)) return NextResponse.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { id: clientId } = await params;
  const body = await request.json().catch(() => null);
  if (!isPcrmUuid(clientId) || !isPcrmUuid(body?.documentId) || !isLinkableDocumentTable(body?.table)
    || (body.workflowRunId && !isPcrmUuid(body.workflowRunId))) {
    return NextResponse.json({ ok: false, error: "연결할 고객과 문서를 확인해 주세요." }, { status: 400 });
  }
  try {
    const db = getSupabaseAdmin();
    const link = await linkUnassignedProjectDocument(db, body.table, body.documentId, { clientId, workflowRunId: body.workflowRunId ?? "" });
    const workflowSynced = await syncAfterDocumentSave(db, link);
    return NextResponse.json({ ok: true, ...link, workflowSynced });
  } catch (error) {
    const response = documentLinkErrorResponse(error);
    if (response) return response;
    console.error("[client document link]", error);
    return NextResponse.json({ ok: false, error: "문서를 연결하지 못했습니다." }, { status: 500 });
  }
}
