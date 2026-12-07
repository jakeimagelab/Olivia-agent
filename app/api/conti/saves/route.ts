import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { moveRecordToTrash } from "@/lib/trash";
import { documentLinkErrorResponse, resolveProjectDocumentLink } from "@/lib/clients/documentLinking";
import { syncAfterDocumentSave } from "@/lib/clients/documentWorkflow";
import { logPortalEvent } from "@/lib/clientPortal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const db = getSupabaseAdmin();
    const { data, error } = await db
      .from("conti_saves")
      .select("id, hospital_name, specialties, title, saved_at, result, client_id, workflow_run_id")
      .order("saved_at", { ascending: false })
      .limit(20);

    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, data });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 500 });
  }
}

async function existingConti(db: ReturnType<typeof getSupabaseAdmin>, id: string) {
  const result = await db.from("conti_saves").select("id,hospital_name,client_id,workflow_run_id").eq("id", id).maybeSingle();
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

export async function POST(req: NextRequest) {
  try {
    const { hospitalName, specialties, title, result, clientId, workflowRunId, id } = await req.json();
    const db = getSupabaseAdmin();
    const existing = id ? await existingConti(db, id) : null;
    if (id && !existing) return NextResponse.json({ ok: false, error: "저장한 콘티를 찾을 수 없습니다." }, { status: 404 });
    const link = await resolveProjectDocumentLink(db, {
      hospitalName: hospitalName || existing?.hospital_name, requestedClientId: clientId, requestedRunId: workflowRunId,
      current: existing ? { clientId: existing.client_id, workflowRunId: existing.workflow_run_id } : undefined,
    });

    const fields = {
      specialties: specialties || [], title: title || "", result,
      client_id: link.clientId, workflow_run_id: link.workflowRunId,
    };
    const saved = existing
      ? await updateLegacyConti(db, existing, { ...fields, saved_at: new Date().toISOString() })
      : await db.from("conti_saves").insert({ hospital_name: hospitalName || "병원명 없음", ...fields }).select("id").single();
    if (saved.error) throw new Error(saved.error.message);
    if (!saved.data) return NextResponse.json({ ok: false, error: "콘티의 연결 정보가 변경되었습니다. 다시 열어 주세요." }, { status: 409 });

    if (!existing) await logPortalEvent({ ...link, eventType: "conti_ready", targetType: "conti_saves", targetId: saved.data.id })
      .catch((error) => { console.error("[conti] 콘티 이벤트 기록 실패", error); });
    const workflowSynced = await syncAfterDocumentSave(db, link);
    return NextResponse.json({ ok: true, id: saved.data.id, ...link, workflowSynced });
  } catch (error) {
    return documentLinkErrorResponse(error) ?? NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "콘티 저장에 실패했습니다." }, { status: 500 });
  }
}

async function updateLegacyConti(db: ReturnType<typeof getSupabaseAdmin>, existing: NonNullable<Awaited<ReturnType<typeof existingConti>>>, patch: Record<string, unknown>) {
  let query = db.from("conti_saves").update(patch).eq("id", existing.id);
  query = existing.client_id ? query.eq("client_id", existing.client_id) : query.is("client_id", null);
  query = existing.workflow_run_id ? query.eq("workflow_run_id", existing.workflow_run_id) : query.is("workflow_run_id", null);
  return query.select("id").maybeSingle();
}

export async function PATCH(req: NextRequest) {
  try {
    const { id, hospitalName, clientId, workflowRunId } = await req.json();
    if (!id) return NextResponse.json({ ok: false, error: "id 필요" }, { status: 400 });
    const db = getSupabaseAdmin();
    const existing = await existingConti(db, id);
    if (!existing) return NextResponse.json({ ok: false, error: "연결할 콘티를 찾을 수 없습니다." }, { status: 404 });
    const link = await resolveProjectDocumentLink(db, {
      hospitalName: hospitalName || existing.hospital_name, requestedClientId: clientId, requestedRunId: workflowRunId,
      current: { clientId: existing.client_id, workflowRunId: existing.workflow_run_id },
    });
    const name = hospitalName || existing.hospital_name;
    const saved = await updateLegacyConti(db, existing, {
      hospital_name: name, client_id: link.clientId, workflow_run_id: link.workflowRunId,
    });
    if (saved.error) throw new Error(saved.error.message);
    if (!saved.data) return NextResponse.json({ ok: false, error: "콘티의 연결 정보가 변경되었습니다. 다시 열어 주세요." }, { status: 409 });
    const workflowSynced = await syncAfterDocumentSave(db, link);
    return NextResponse.json({ ok: true, ...link, hospitalName: name, workflowSynced });
  } catch (error) {
    return documentLinkErrorResponse(error) ?? NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "콘티를 연결하지 못했습니다." }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) return NextResponse.json({ ok: false, error: "id 필요" }, { status: 400 });

    const db = getSupabaseAdmin();
    const item = await moveRecordToTrash(db, "conti_save", id);
    return NextResponse.json({ ok: true, trashId: item.id });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 500 });
  }
}
