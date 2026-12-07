import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { documentLinkErrorResponse, resolveProjectDocumentLink } from "@/lib/clients/documentLinking";
import { syncAfterDocumentSave } from "@/lib/clients/documentWorkflow";
import { logPortalEvent } from "@/lib/clientPortal";
import { contractContentUpdate } from "@/lib/contract/contractEdits";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.nextUrl.searchParams.get("limit") || 50)));
    const sourceQuoteId = req.nextUrl.searchParams.get("sourceQuoteId");
    const query = getSupabaseAdmin().from("contracts").select("*");
    const { data, error } = await (sourceQuoteId ? query.eq("source_quote_id", sourceQuoteId) : query)
      .order("updated_at", { ascending: false }).limit(limit);
    if (error) throw error;
    return NextResponse.json({ ok: true, contracts: data ?? [] });
  } catch (error) {
    return NextResponse.json({ ok: false, contracts: [], error: error instanceof Error ? error.message : "계약서 조회 실패" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const supabase = getSupabaseAdmin();
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ ok: false, error: "계약서 저장 요청 형식이 올바르지 않습니다." }, { status: 400 });
  }
  let content: Record<string, unknown>;
  try {
    content = contractContentUpdate(body);
  } catch (error) {
    return NextResponse.json({ ok: false, error: (error as Error).message }, { status: 400 });
  }
  let link;
  try {
    const quote = body.sourceQuoteId
      ? await supabase.from("quotes").select("client_id,workflow_run_id,hospital_name").eq("id", body.sourceQuoteId).maybeSingle()
      : null;
    if (quote?.error) throw new Error(quote.error.message);
    link = await resolveProjectDocumentLink(supabase, {
      hospitalName: body.hospitalName || quote?.data?.hospital_name,
      requestedClientId: body.clientId,
      requestedRunId: body.workflowRunId,
      current: quote?.data ? { clientId: quote.data.client_id, workflowRunId: quote.data.workflow_run_id } : undefined,
    });
  } catch (error) {
    return documentLinkErrorResponse(error)
      ?? NextResponse.json({ ok: false, error: "계약서에 연결할 촬영 건을 확인하지 못했습니다." }, { status: 500 });
  }
  const { clientId, workflowRunId } = link;

  const { data, error } = await supabase
    .from("contracts")
    .insert({
      quote_number: body.quoteNumber ?? null,
      hospital_name: body.hospitalName ?? "",
      client_id: clientId,
      workflow_run_id: workflowRunId,
      source_quote_id: body.sourceQuoteId ?? null,
      contact_name: body.contactName ?? "",
      email: body.email ?? "",
      quote_data: {},
      ...content,
      signature_data_url: body.signatureDataUrl ?? null,
    })
    .select("id, created_at, updated_at")
    .single();

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  const [workflowSynced] = await Promise.all([
    syncAfterDocumentSave(supabase, link),
    logPortalEvent({ clientId, workflowRunId, eventType: "contract_ready", targetType: "contracts", targetId: data.id })
      .catch((error) => { console.error("[OLIVIA] 계약서 이벤트 기록 실패", error); }),
  ]);
  return NextResponse.json({ ok: true, id: data.id, createdAt: data.created_at, updatedAt: data.updated_at, ...link, workflowSynced });
}
