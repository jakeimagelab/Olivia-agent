import { NextRequest, NextResponse } from "next/server";
import { documentLinkErrorResponse, resolveProjectDocumentLink } from "@/lib/clients/documentLinking";
import { getSupabaseAdmin } from "@/lib/supabase";
import { importCanonicalConti } from "@/lib/conti/canonicalService";
import { MAX_CONTI_EXCEL_BYTES, parseContiExcel } from "@/lib/conti/excelImport";
import { isContiUuid } from "@/lib/conti/sceneCollaboration";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!form || !file || typeof file === "string") return NextResponse.json({ ok: false, error: "엑셀 파일을 선택해 주세요." }, { status: 400 });
  if (file.size > MAX_CONTI_EXCEL_BYTES) return NextResponse.json({ ok: false, error: "파일은 4.4MB 이하로 준비해 주세요." }, { status: 413 });
  const hospitalId = form.get("hospitalId") || null;
  const workflowRunId = form.get("workflowRunId") || null;
  if ((hospitalId !== null && !isContiUuid(hospitalId)) || (workflowRunId !== null && !isContiUuid(workflowRunId))) {
    return NextResponse.json({ ok: false, error: "연결할 병원과 프로젝트 정보를 확인해 주세요." }, { status: 400 });
  }

  let excel;
  try {
    excel = parseContiExcel(new Uint8Array(await file.arrayBuffer()), file.name);
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "엑셀을 가져오지 못했습니다." }, { status: 400 });
  }

  if (form.get("preview") === "1") return NextResponse.json({ ok: true, excel });
  try {
    const title = file.name.replace(/\.(xlsx|xls|csv)$/i, "");
    const link = await resolveProjectDocumentLink(getSupabaseAdmin(), {
      hospitalName: excel.hospitalName || title.replace(/\s*(?:촬영\s*)?콘티\s*$/, ""),
      requestedClientId: hospitalId, requestedRunId: workflowRunId,
    });
    return NextResponse.json(await importCanonicalConti({
      hospitalId: link.clientId, workflowRunId: link.workflowRunId, excel, title,
    }));
  } catch (error) {
    const response = documentLinkErrorResponse(error);
    if (response) return response;
    console.error("[conti] excel import failed", error);
    const message = error instanceof Error && error.message.endsWith("DB 마이그레이션이 필요합니다.")
      ? error.message : "엑셀 콘티를 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
