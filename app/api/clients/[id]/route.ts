import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { moveRecordToTrash } from "@/lib/trash";
import { isOptionalClientDetailColumnMissing, withClientDetailDefaults } from "@/lib/clientDetailFallback";
import { isMissingColumnError } from "@/lib/dbErrors";
import { reconcileClientDocuments } from "@/lib/clients/documentWorkflow";
import { getWorkflowPhaseProgress } from "@/lib/workflow";
import { createEventDeduplicationKey, emitOliviaEvent } from "@/lib/olivia/events";
import { cancelWorkflow } from "@/lib/workflowAutomation";
import { APPROVED_QUOTE_STATUSES } from "@/lib/clientWorkspace/quoteSelection";
import { loadSignedMailContract } from "@/lib/document-mail/repository";
import { effectiveWorkflowChecks, workflowCheckProgress } from "@/lib/workflowChecks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/* ── 실제 DB 컬럼: hospital_name, contact_name, phone, email, specialty, memo ── */
/* ── 확장 컬럼(2026-07-27 고객관리 개편, 마이그레이션 미적용 시 자동 폴백): director_name,
     address, website_url, instagram_url, naver_place_url, manager_staff, referral_source, notes ── */
const EXTENDED_CLIENT_COLUMNS = "director_name, address, website_url, instagram_url, naver_place_url, manager_staff, referral_source, notes";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const supabase = getSupabaseAdmin();
  const { id } = await params;
  const searchParams = new URL(req.url).searchParams;
  const requestedRunId = searchParams.get("workflowRunId");
  const strictWorkflowRunId = searchParams.get("strictWorkflowRunId") === "1";
  const clientOnly = searchParams.get("workflowMode") === "client-only";

  // client_id가 없어서 프론트가 자리표시자("_by-workflow")로 보낸 경우,
  // 잘못된 UUID로 clients 테이블을 조회하지 않고 곧바로 자가치유 경로로 진입한다.
  if (id === "_by-workflow") {
    if (!requestedRunId) return NextResponse.json({ ok: false, error: "workflowRunId가 필요합니다." }, { status: 400 });
    if (strictWorkflowRunId) return NextResponse.json({ ok: false, error: "엄격 조회에는 실제 고객 ID가 필요합니다." }, { status: 400 });
    return healClientLinkAndRespond(supabase, requestedRunId);
  }

  const [initialClientRes, runsRes, quotesRes, contractsRes, artifactsRes] = await Promise.all([
    supabase.from("clients")
      .select(`id, hospital_name, contact_name, phone, email, specialty, memo, created_at, original_photos_link, retouched_photos_link, total_paid_amount, available_points, total_earned_points, reward_tier, quote_amount, quote_vat, quote_total, contract_amount, contract_vat, contract_total, contract_signed_at, ${EXTENDED_CLIENT_COLUMNS}`)
      .eq("id", id).maybeSingle(),
    supabase.from("workflow_runs")
      .select("*").eq("client_id", id)
      .order("created_at", { ascending: false }),
    // quotes/contracts 테이블이 아직 없는 프로젝트도 있어 실패해도 전체 응답을 막지 않는다 (아래에서 error는 무시하고 빈 배열로 처리).
    supabase.from("quotes")
      .select("id, quote_number, title, supply_amount, vat, total_amount, status, created_at")
      .eq("client_id", id)
      .order("created_at", { ascending: false })
      .limit(10),
    supabase.from("contracts")
      .select("id, quote_number, quote_data, signature_data_url, created_at")
      .eq("client_id", id)
      .order("created_at", { ascending: false })
      .limit(10),
    supabase.from("workflow_artifacts")
      .select("id, client_id, workflow_run_id, workflow_step_key, document_type, source_table, source_id, title, file_name, mime_type, file_size, status, created_at")
      .eq("client_id", id)
      .eq("status", "ready")
      .order("created_at", { ascending: false })
      .limit(50),
  ]);
  let clientRes = initialClientRes;

  if (isMissingColumnError(clientRes.error)) {
    clientRes = await supabase.from("clients")
      .select("id, hospital_name, contact_name, phone, email, specialty, memo, created_at, original_photos_link, retouched_photos_link, total_paid_amount, available_points, total_earned_points, reward_tier, quote_amount, quote_vat, quote_total, contract_amount, contract_vat, contract_total, contract_signed_at")
      .eq("id", id).maybeSingle();
  }
  if (isOptionalClientDetailColumnMissing(clientRes.error)) {
    clientRes = await supabase.from("clients")
      .select("id, hospital_name, contact_name, phone, email, specialty, memo, created_at, original_photos_link, retouched_photos_link")
      .eq("id", id)
      .maybeSingle();
  }

  if (clientRes.error) {
    return NextResponse.json({ ok: false, error: clientRes.error.message }, { status: 500 });
  }
  if (!clientRes.data) {
    if (requestedRunId && !strictWorkflowRunId) return healClientLinkAndRespond(supabase, requestedRunId);
    return NextResponse.json({ ok: false, error: "고객을 찾을 수 없습니다." }, { status: 404 });
  }

  let c = withClientDetailDefaults(clientRes.data);
  const hospitalName = (c.hospital_name ?? "") as string;
  let workflowRuns = runsRes.data ?? [];
  if (requestedRunId && strictWorkflowRunId && !workflowRuns.some((run) => run.id === requestedRunId)) {
    return NextResponse.json({ ok: false, error: "요청한 고객의 촬영 건을 찾을 수 없습니다." }, { status: 404 });
  }
  let workflowRun = clientOnly
    ? null
    : workflowRuns.find((run) => run.id === requestedRunId)
      ?? workflowRuns.find((run) => run.status === "active" && run.run_kind !== "additional_shooting")
      ?? workflowRuns.find((run) => run.status === "active")
      ?? workflowRuns[0]
      ?? null;

  let unlinkedDocuments: Awaited<ReturnType<typeof reconcileClientDocuments>>["unlinked"] = [];
  if (!clientOnly && !runsRes.error) {
    try {
      const matched = await reconcileClientDocuments(
        supabase, { id, hospital_name: hospitalName },
        requestedRunId || workflowRun?.status === "active" ? workflowRun : null,
        !requestedRunId,
      );
      unlinkedDocuments = matched.unlinked;
      if (matched.project) {
        workflowRun = matched.project;
        workflowRuns = workflowRuns.some((run) => run.id === matched.project?.id)
        ? workflowRuns.map((run) => run.id === matched.project?.id ? matched.project : run)
        : [matched.project, ...workflowRuns];
        if (!c.specialty) {
          const department = await supabase.from("clients").select("specialty").eq("id", id).maybeSingle();
          if (department.data?.specialty) c = { ...c, specialty: department.data.specialty };
        }
      }
    } catch (error) {
      console.error("[client detail] 문서 연결 갱신 실패", error);
    }
  }

  // 서로 의존관계 없는 조회들을 병렬로 — 매 라운드트립이 버퍼링을 키웠다.
  const [activitiesRes, mailingsRes, quoteRes, contractRes, contiV2Res, reviewRes, finalGalleryRes] = await Promise.all([
    workflowRun?.id
      ? supabase.from("pcrm_activity_logs")
          .select("*")
          .eq("client_id", id)
          .eq("workflow_run_id", workflowRun.id)
          .order("created_at", { ascending: false })
          .limit(20)
      : Promise.resolve({ data: [], error: null }),
    supabase.from("mailing_queue")
      .select("id, type, status, subject, to_email, created_at")
      .eq("client_id", id)
      .order("created_at", { ascending: false })
      .limit(10),
    // 코드 요청서 7차(2026-08-16) — 이 workflow_run에 이미 문서가 있으면 그 id를 모달에 넘겨줘야
    // "관련 앱 열기"/"콘티 작성하기"를 눌렀을 때 빈 문서가 아니라 기존 문서를 불러온다
    // (재현된 버그: 더힐피부과신사점, resourceId 없이 ContiBuilder를 열면 항상 빈 콘티로 시작함).
    workflowRun?.id
      ? supabase.from("quotes").select("id,status,created_at,total_amount").eq("workflow_run_id", workflowRun.id).eq("client_id", id).order("created_at", { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    workflowRun?.id
      ? supabase.from("contracts").select("id,status,created_at,signature_data_url").eq("workflow_run_id", workflowRun.id).eq("client_id", id).order("created_at", { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    workflowRun?.id
      ? supabase.from("conti_runs").select("id").eq("workflow_run_id", workflowRun.id).eq("hospital_id", id).order("updated_at", { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    workflowRun?.id
      ? supabase.from("client_reviews")
          .select("id, public_review_text, good_points, created_at")
          .eq("client_id", id)
          .eq("workflow_run_id", workflowRun.id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    workflowRun?.id
      ? supabase.from("photo_galleries")
          .select("id,items:photo_gallery_items(id,title,thumbnail_url,nas_file_url,sort_order)")
          .eq("client_id", id)
          .eq("workflow_run_id", workflowRun.id)
          .in("gallery_type", ["retouched", "final_photo"])
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  let contiSourceTable: "conti_runs" | "conti_saves" = "conti_runs";
  let contiRes = contiV2Res;
  // 신규 V2 run이 아직 없는 과거 프로젝트는 기존 conti_saves id를 그대로 넘겨 호환한다.
  if ((!contiRes.data || contiRes.error) && workflowRun?.id) {
    contiSourceTable = "conti_saves";
    contiRes = await supabase.from("conti_saves").select("id").eq("workflow_run_id", workflowRun.id).eq("client_id", id).order("saved_at", { ascending: false }).limit(1).maybeSingle();
  }
  const contract = contractRes.data;
  const signedContract = contract?.signature_data_url || contract?.status === "signed"
    || (contract?.status === "final" && await loadSignedMailContract(supabase, contract.id).catch((error) => {
      console.error("[client detail] 계약서 서명 기록 조회 실패", error);
      return null;
    }));
  const mailings = mailingsRes.data;
  const resourceIds = {
    quote: quoteRes.data?.id ?? null,
    contract: contractRes.data?.id ?? null,
    conti: contiRes.data?.id ?? null,
  };
  const reviewPhoto = (finalGalleryRes.data?.items ?? [])
    .slice()
    .sort((a: any, b: any) => Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0))[0] ?? null;
  const reviewHandoff = reviewRes.data ? {
    reviewId: reviewRes.data.id,
    reviewText: reviewRes.data.public_review_text || reviewRes.data.good_points || "",
    photoName: reviewPhoto?.title || "",
    photoUrl: reviewPhoto?.nas_file_url || reviewPhoto?.thumbnail_url || "",
  } : null;

  // 프론트가 기대하는 필드명으로 정규화
  const client = {
    ...c,
    name:         hospitalName,
    manager_name: c.contact_name ?? "",
    department:   c.specialty    ?? "",
  };

  // 코드 요청서 6차(2026-08-16) — DetailView가 ClientWorkspaceView와 같은 클릭형 7단계
  // 진행바(ProjectWorkflowStepper)를 쓰려면 이 phase 진행률이 필요하다. workspace/route.ts와
  // 계산 로직을 중복 구현하지 않고 같은 lib/workflow.ts 함수를 그대로 재사용한다.
  const workflowSummary = workflowRun
    ? getWorkflowPhaseProgress(workflowRun.current_step_key, workflowRun.status)
    : null;
  const workflowChecks = workflowRun
    ? effectiveWorkflowChecks({ checks: workflowRun.checks, currentStepKey: workflowRun.current_step_key, status: workflowRun.status })
    : null;

  return NextResponse.json({
    ok: true,
    client,
    workflowRun: workflowRun ? { ...workflowRun, checks: workflowChecks } : null,
    workflowRuns,
    workflowSummary,
    workflowCheckProgress: workflowChecks ? workflowCheckProgress(workflowChecks) : null,
    resourceIds,
    contiSourceTable: resourceIds.conti ? contiSourceTable : null,
    unlinkedDocuments,
    resourceMeta: {
      quote: quoteRes.data ? { status: quoteRes.data.status, isApproved: APPROVED_QUOTE_STATUSES.has(quoteRes.data.status) } : null,
      contract: contract ? { signed: Boolean(signedContract), createdAt: contract.created_at } : null,
    },
    mailingQueue: mailings ?? [],
    quotes: quotesRes.error ? [] : quotesRes.data ?? [],
    contracts: contractsRes.error ? [] : contractsRes.data ?? [],
    artifacts: artifactsRes.error
      ? []
      : (artifactsRes.data ?? []).filter((artifact) => !workflowRun?.id || artifact.workflow_run_id === workflowRun.id || artifact.workflow_run_id === null),
    activities: activitiesRes.error ? [] : activitiesRes.data ?? [],
    reviewHandoff,
  });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const supabase = getSupabaseAdmin();
  const { id } = await params;
  const body = await req.json();

  // 프론트 필드 → 실제 DB 컬럼 매핑
  // 담당자(contact_name)와 원장명(director_name)은 서로 다른 사람이므로 별도 컬럼에 저장한다.
  const patch: Record<string, unknown> = {};
  const hospitalName = body.name || body.hospital_name;
  if (hospitalName !== undefined)                       patch.hospital_name   = hospitalName;
  if (body.contact_name    !== undefined)               patch.contact_name    = body.contact_name    || null;
  if (body.manager_name    !== undefined)               patch.contact_name    = body.manager_name     || null;
  if (body.director_name   !== undefined)               patch.director_name   = body.director_name    || null;
  if (body.phone           !== undefined)               patch.phone           = body.phone            || null;
  if (body.email           !== undefined)               patch.email           = body.email            || null;
  if (body.specialty       !== undefined)               patch.specialty       = body.specialty         || null;
  if (body.department      !== undefined)               patch.specialty       = body.department        || null;
  if (body.memo            !== undefined)               patch.memo            = body.memo              || null;
  if (body.address         !== undefined)               patch.address         = body.address           || null;
  if (body.website_url     !== undefined)               patch.website_url     = body.website_url        || null;
  if (body.instagram_url   !== undefined)               patch.instagram_url   = body.instagram_url      || null;
  if (body.naver_place_url !== undefined)               patch.naver_place_url = body.naver_place_url    || null;
  if (body.manager_staff   !== undefined)               patch.manager_staff   = body.manager_staff      || null;
  if (body.referral_source !== undefined)               patch.referral_source = body.referral_source    || null;
  if (body.notes           !== undefined)               patch.notes           = body.notes              || null;

  if (Object.keys(patch).length === 0)
    return NextResponse.json({ ok: true });

  let { error } = await supabase.from("clients").update(patch).eq("id", id);
  // 확장 필드 마이그레이션이 아직 안 돌았으면, 그 필드들만 빼고 나머지는 저장되도록 한 번 더 시도한다.
  if (isMissingColumnError(error)) {
    const EXTENDED_KEYS = ["director_name", "address", "website_url", "instagram_url", "naver_place_url", "manager_staff", "referral_source", "notes"];
    const basePatch = Object.fromEntries(Object.entries(patch).filter(([key]) => !EXTENDED_KEYS.includes(key)));
    if (Object.keys(basePatch).length > 0) {
      ({ error } = await supabase.from("clients").update(basePatch).eq("id", id));
    } else {
      error = null;
    }
  }
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });

  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const supabase = getSupabaseAdmin();
  const { id } = await params;
  try {
    const { data: activeRuns, error: activeRunsError } = await supabase.from("workflow_runs")
      .select("id")
      .eq("client_id", id)
      .in("status", ["active", "paused"]);
    if (activeRunsError) throw activeRunsError;
    const item = await moveRecordToTrash(supabase, "client", id);
    // 고객관리가 기준 데이터이므로, 고객을 삭제하면 연결된 프로젝트도 홈 화면 칸반보드에서
    // 곧바로 사라지도록 취소 처리한다. workflow_runs 자체는 남겨 감사·복구 시 참고할 수 있게 유지한다.
    for (const run of activeRuns ?? []) {
      const result = await cancelWorkflow(supabase, {
        workflow_run_id: run.id,
        reason: "고객 레코드 삭제",
      });
      if (!result.ok) throw new Error(result.reason);
    }
    return NextResponse.json({ ok: true, trashId: item.id });
  } catch (error) {
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : "고객 삭제 실패" }, { status: 500 });
  }
}

/**
 * workflow_runs.client_id가 비어있거나(null) 존재하지 않는 고객을 가리킬 때,
 * 워크플로우의 client_name으로 "기존" 고객을 찾아 재연결한다.
 * 고객관리(clients)가 기준 데이터이므로 여기서 새 고객을 만들지는 않는다 —
 * 예전엔 매칭되는 고객이 없으면 새로 만들어버려서, 고객관리에서 삭제한 고객이 칸반카드를
 * 클릭할 때마다 되살아나는 문제가 있었다 (신규 생성은 app/api/workflow/start에서만 한다).
 * 재연결에 성공하면 409로 healedClientId를 내려주고, 프론트는 그 id로 즉시 재조회한다.
 */
async function healClientLinkAndRespond(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  requestedRunId: string
) {
  const { data: run } = await supabase.from("workflow_runs").select("id, client_id, client_name, project_id, status").eq("id", requestedRunId).maybeSingle();
  const runClientName = String(run?.client_name || "").trim();
  if (run && run.status !== "canceled" && runClientName) {
    const { data: candidates } = await supabase.from("clients").select("id, hospital_name").ilike("hospital_name", `%${runClientName}%`).limit(5);
    const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, "");
    const matched = (candidates ?? []).find((row) => normalize(row.hospital_name) === normalize(runClientName));

    if (matched?.id) {
      const { data: updated, error: updateError } = await supabase.from("workflow_runs")
        .update({ client_id: matched.id, updated_at: new Date().toISOString() })
        .eq("id", run.id)
        .select("id")
        .maybeSingle();
      if (updateError || !updated) {
        return NextResponse.json({ ok: false, error: updateError?.message || "고객 연결을 복구하지 못했습니다." }, { status: 500 });
      }
      try {
        await emitOliviaEvent(supabase, {
          eventType: "workflow.client_relinked",
          eventSource: "client_link_repair",
          clientId: matched.id,
          projectId: run.project_id ?? null,
          workflowRunId: run.id,
          payload: { previousClientId: run.client_id ?? null, nextClientId: matched.id, reason: "client_name exact match repair" },
          deduplicationKey: createEventDeduplicationKey("workflow.client_relinked", run.id, matched.id),
        });
      } catch (eventError) {
        return NextResponse.json({
          ok: false,
          error: eventError instanceof Error ? `고객 연결은 복구했지만 이벤트 기록에 실패했습니다: ${eventError.message}` : "고객 연결 이벤트 기록에 실패했습니다.",
          healedClientId: matched.id,
        }, { status: 500 });
      }
      return NextResponse.json({ ok: false, error: "고객 연결이 어긋나 있어 방금 복구했습니다. 새로고침해주세요.", healedClientId: matched.id }, { status: 409 });
    }
  }
  return NextResponse.json({ ok: false, error: "고객을 찾을 수 없습니다." }, { status: 404 });
}
