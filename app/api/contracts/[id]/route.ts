import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { documentLinkErrorResponse, resolveProjectDocumentLink } from "@/lib/clients/documentLinking";
import { syncAfterDocumentSave } from "@/lib/clients/documentWorkflow";
import { contractContentUpdate } from "@/lib/contract/contractEdits";
import { getContractEditLock } from "@/lib/contract/contractEditLock";
import { loadSignedMailContract } from "@/lib/document-mail/repository";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type ContractRouteContext = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: ContractRouteContext) {
  const { id } = await ctx.params;
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.from("contracts").select("*").eq("id", id).single();
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 404 });
  try {
    const [editLock, signed] = await Promise.all([
      getContractEditLock(supabase, data),
      loadSignedMailContract(supabase, id),
    ]);
    return NextResponse.json({
      ok: true, data, editLock,
      customerSignature: signed ? { signedAt: signed.signed_at, signerName: signed.signer_name } : null,
    });
  } catch (error) {
    console.error("[ContractEdit] 계약 확인 상태 조회 실패", error);
    return NextResponse.json({ ok: false, error: "계약서의 확인 상태를 불러오지 못했습니다." }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest, ctx: ContractRouteContext) {
  const { id } = await ctx.params;
  const body = await req.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ ok: false, error: "계약서 저장 요청 형식이 올바르지 않습니다." }, { status: 400 });
  }
  const supabase = getSupabaseAdmin();

  let update: Record<string, unknown>;
  try {
    update = contractContentUpdate(body);
  } catch (error) {
    return NextResponse.json({ ok: false, error: (error as Error).message }, { status: 400 });
  }

  const { data: current, error: lookupError } = await supabase.from("contracts")
    .select("id,status,hospital_name,client_id,workflow_run_id,source_quote_id,updated_at").eq("id", id).maybeSingle();
  if (lookupError) return NextResponse.json({ ok: false, error: lookupError.message }, { status: 500 });
  if (!current) return NextResponse.json({ ok: false, error: "계약서를 찾을 수 없습니다." }, { status: 404 });
  try {
    const editLock = await getContractEditLock(supabase, current);
    if (editLock) return NextResponse.json({ ok: false, error: editLock, editLock }, { status: 409 });
  } catch (error) {
    console.error("[ContractEdit] 계약 확인 상태 조회 실패", error);
    return NextResponse.json({ ok: false, error: "계약서의 확인 상태를 불러오지 못했습니다." }, { status: 500 });
  }
  const conflict = () => NextResponse.json({
    ok: false, error: "다른 화면에서 계약서가 변경되었습니다. 입력 내용을 복사한 뒤 계약서를 다시 열어 주세요.",
  }, { status: 409 });
  if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== current.updated_at) return conflict();
  update.updated_at = new Date(Math.max(Date.now(), (Date.parse(current.updated_at ?? "") || 0) + 1)).toISOString();
  if (body.signatureDataUrl !== undefined) update.signature_data_url = body.signatureDataUrl;
  if (typeof body.hospitalName === "string") update.hospital_name = body.hospitalName;
  if (body.contactName !== undefined) update.contact_name = body.contactName;
  if (body.email !== undefined) update.email = body.email;
  if (body.status !== undefined) update.status = body.status;

  let link;
  try {
    const quote = current.source_quote_id && (!current.client_id || !current.workflow_run_id)
      ? await supabase.from("quotes").select("client_id,workflow_run_id").eq("id", current.source_quote_id).maybeSingle()
      : null;
    if (quote?.error) throw new Error(quote.error.message);
    link = await resolveProjectDocumentLink(supabase, {
      hospitalName: body.hospitalName || current.hospital_name,
      requestedClientId: body.clientId,
      requestedRunId: body.workflowRunId,
      current: {
        clientId: current.client_id ?? quote?.data?.client_id,
        workflowRunId: current.workflow_run_id ?? quote?.data?.workflow_run_id,
      },
    });
  } catch (error) {
    return documentLinkErrorResponse(error)
      ?? NextResponse.json({ ok: false, error: "계약서에 연결할 촬영 건을 확인하지 못했습니다." }, { status: 500 });
  }
  if (!current.client_id) update.client_id = link.clientId;
  if (!current.workflow_run_id) update.workflow_run_id = link.workflowRunId;

  let mutation = supabase.from("contracts").update(update).eq("id", id).eq("status", current.status);
  mutation = current.updated_at == null ? mutation.is("updated_at", null) : mutation.eq("updated_at", current.updated_at);
  if (!current.client_id) mutation = mutation.is("client_id", null);
  if (!current.workflow_run_id) mutation = mutation.is("workflow_run_id", null);
  const { data: saved, error } = await mutation.select("updated_at").maybeSingle();
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  if (!saved) return conflict();

  const workflowSynced = await syncAfterDocumentSave(supabase, link);
  return NextResponse.json({ ok: true, updatedAt: saved.updated_at, ...link, workflowSynced });
}
