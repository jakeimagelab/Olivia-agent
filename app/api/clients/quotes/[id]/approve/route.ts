import { NextRequest, NextResponse } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";
import { linkNewClientToQuote, resolveQuoteClient } from "@/lib/olivia/tools/quoteClientLink";
import { isMissingColumnError } from "@/lib/dbErrors";
import { documentLinkErrorResponse, findDocumentClients, repairProjectDocumentLinks, resolveProjectDocumentLink } from "@/lib/clients/documentLinking";
import { fillApprovedQuoteDetails, syncProjectDocumentWorkflow } from "@/lib/clients/documentWorkflow";
import { createContractFromQuote } from "@/lib/core/commands/document";
import { completeStep } from "@/lib/core/commands/workflow";
import { APPROVED_QUOTE_STATUSES } from "@/lib/clientWorkspace/quoteSelection";
import { getWorkflowDisplayStepKey } from "@/lib/workflow";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isAdminSession(req)) return NextResponse.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const db = getSupabaseAdmin();
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  try {
    const { data: quote, error } = await db.from("quotes").select("*").eq("id", id).maybeSingle();
    if (error) throw error;
    if (!quote) return NextResponse.json({ ok: false, error: "승인할 견적서를 찾지 못했습니다." }, { status: 404 });

    let link;
    if (quote.client_id || quote.workflow_run_id) {
      link = await resolveProjectDocumentLink(db, {
        requestedClientId: body?.clientId,
        current: { clientId: quote.client_id, workflowRunId: quote.workflow_run_id },
      });
    } else {
      const exactMatches = body?.clientId ? [] : await findDocumentClients(db, quote.hospital_name);
      const candidates = exactMatches.length || body?.clientId ? exactMatches : (await resolveQuoteClient(db, quote)).candidates;
      if (candidates.length > 1) {
        return NextResponse.json({ ok: false, requiresClientChoice: true, candidates }, { status: 409 });
      }
      const chosenClientId = body?.clientId || candidates[0]?.id;
      const chosen = await linkNewClientToQuote(db, {
        resourceId: id, clientId: chosenClientId, hospitalName: quote.hospital_name,
        contactName: quote.contact_name, phone: quote.phone, email: quote.email,
      });
      link = { clientId: chosen.client.id, workflowRunId: chosen.workflowRunId };
    }

    const approvedAt = quote.approved_at || new Date().toISOString();
    const status = APPROVED_QUOTE_STATUSES.has(quote.status) ? quote.status : "approved";
    const updatedFields = { status, client_id: link.clientId, workflow_run_id: link.workflowRunId };
    const storeApproval = (fields: Record<string, unknown>) => db.from("quotes").update(fields).eq("id", id)
      .or(`client_id.is.null,client_id.eq.${link.clientId}`)
      .or(`workflow_run_id.is.null,workflow_run_id.eq.${link.workflowRunId}`)
      .select("id").maybeSingle();
    let approval = await storeApproval({ ...updatedFields, approved_at: approvedAt });
    if (isMissingColumnError(approval.error) && /approved_at/.test(approval.error?.message ?? "")) approval = await storeApproval(updatedFields);
    if (approval.error) throw approval.error;
    if (!approval.data) return NextResponse.json({ ok: false, error: "견적서의 촬영 건 연결이 변경되었습니다. 다시 열어 주세요." }, { status: 409 });

    await fillApprovedQuoteDetails(db, link, quote);
    const [client, project] = await Promise.all([
      db.from("clients").select("id,hospital_name").eq("id", link.clientId).maybeSingle(),
      db.from("workflow_runs").select("*").eq("id", link.workflowRunId).eq("client_id", link.clientId).maybeSingle(),
    ]);
    if (client.error || project.error || !client.data || !project.data) {
      throw new Error("견적서에 연결된 고객과 촬영 건을 확인하지 못했습니다.");
    }
    if (project.data.status === "active" && getWorkflowDisplayStepKey(project.data.current_step_key) === "quote") {
      const completed = await completeStep(link.workflowRunId, "quote", db);
      if (!completed.ok) throw new Error(completed.reason);
    }

    // A matching contract already saved independently takes precedence over a new draft.
    const repaired = await repairProjectDocumentLinks(db, client.data, project.data);
    const existingContract = await db.from("contracts").select("id").eq("workflow_run_id", link.workflowRunId)
      .eq("client_id", link.clientId).limit(1).maybeSingle();
    if (existingContract.error) throw new Error(existingContract.error.message);
    let contractId = existingContract.data?.id ?? null;
    if (!contractId) {
      const contract = await createContractFromQuote(id, db);
      if (contract.ok) contractId = contract.value.contractId;
      else if (contract.code === "CONTRACT_SOURCE_CONFLICT" && typeof contract.details?.contractId === "string") {
        contractId = contract.details.contractId;
      } else throw new Error(contract.reason);
    }

    const synchronized = await syncProjectDocumentWorkflow(db, link);
    return NextResponse.json({
      ok: true, ...link, approvedAt, contractId, currentStepKey: synchronized.current_step_key, unlinkedDocuments: repaired.unlinked,
    });
  } catch (error) {
    const linkResponse = documentLinkErrorResponse(error);
    if (linkResponse) return linkResponse;
    console.error("[clients/quotes/approve]", error);
    return NextResponse.json({ ok: false, error: "견적 승인과 고객 연결을 마치지 못했습니다. 잠시 후 다시 시도해 주세요." }, { status: 500 });
  }
}
