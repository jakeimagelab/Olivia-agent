import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ensurePortalAccess } from "@/lib/clientPortal";
import { linkUnassignedPhotoGalleries } from "@/lib/clientGalleryLinking";
import { createEventDeduplicationKey, emitOliviaEventSafely } from "@/lib/olivia/events";
import { isActiveWorkflowStep } from "@/lib/workflow";
import { buildNextAction, createStepTasks, ensureStepRun, logAgent } from "@/lib/workflowAutomation";
import { writeWorkflowCheckSafely } from "@/lib/workflowCheckPersistence";

export type CreateClientWithWorkflowInput = {
  hospitalName: string;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  specialty?: string | null;
  memo?: string | null;
  startStepKey?: string | null;
  eventSource?: string;
  creationKey?: string;
  explicitlyNew?: boolean;
};

async function startWorkflowRun(
  db: SupabaseClient,
  clientId: string,
  hospitalName: string,
  input: Pick<CreateClientWithWorkflowInput, "startStepKey" | "eventSource">,
  id: string,
) {
  const requestedStep = typeof input.startStepKey === "string" ? input.startStepKey : "";
  const startStepKey = isActiveWorkflowStep(requestedStep) ? requestedStep : "quote";
  const { data: run, error: runError } = await db.from("workflow_runs").insert({
    id,
    client_id: clientId,
    client_name: hospitalName,
    current_step_key: startStepKey,
    next_action: buildNextAction(startStepKey),
    status: "active",
    started_at: new Date().toISOString(),
  }).select().single();
  if (runError?.code === "23505") {
    const existing = await db.from("workflow_runs").select("*").eq("id", id).eq("client_id", clientId).eq("status", "active").maybeSingle();
    if (existing.data) return existing.data;
  }
  if (runError || !run) throw new Error(runError?.message || "워크플로우 생성 결과를 확인하지 못했습니다.");

  if (run?.id) {
    await ensureStepRun(db, run.id, startStepKey, "in_progress");
    const taskResult = await createStepTasks(db, run.id, startStepKey);
    await logAgent(db, {
      workflow_run_id: run.id,
      log_type: "workflow_started",
      message: `${hospitalName} 고객이 ${startStepKey} 단계에 연결되었습니다. 이전 단계도 필요하면 진행할 수 있습니다.`,
      output_summary: `created_tasks: ${taskResult.created.length}`,
    });
    await emitOliviaEventSafely(db, {
      eventType: "workflow.started",
      eventSource: input.eventSource || "clients_api",
      clientId,
      workflowRunId: run.id,
      actorType: "admin",
      payload: { firstStepKey: startStepKey, clientName: hospitalName },
      deduplicationKey: createEventDeduplicationKey("workflow.started", run.id),
    });
  }
  return run;
}

export function documentCreationId(scope: string, key: string) {
  const bytes = createHash("sha256").update(scope).update("\0").update(key).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const id = bytes.toString("hex");
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join("-");
}

export async function ensureActiveClientWorkflow(
  db: SupabaseClient,
  client: { id: string; hospital_name: string },
  input: Pick<CreateClientWithWorkflowInput, "startStepKey" | "eventSource"> = {},
) {
  const [active, latest] = await Promise.all([
    db.from("workflow_runs").select("*").eq("client_id", client.id).eq("status", "active").order("created_at", { ascending: false }).order("id").limit(1).maybeSingle(),
    db.from("workflow_runs").select("*").eq("client_id", client.id).order("created_at", { ascending: false }).order("id").limit(1).maybeSingle(),
  ]);
  if (active.error || latest.error) throw new Error(active.error?.message || latest.error?.message);
  if (active.data) return active.data;
  if (latest.data?.status === "active") return latest.data;
  // Simultaneous saves without an active project compete for the same primary key.
  const id = documentCreationId("client-document-project", [client.id, latest.data?.id ?? "first"].join("/"));
  return startWorkflowRun(db, client.id, client.hospital_name, input, id);
}

// 고객 등록 = client 생성 + 활성 workflow_run 생성 + 포털 생성(고객관리 3단 워크스페이스
// 개편 2026-08-09) — 이미 존재하는 고객이면 활성 workflow_run/포털이 없을 때만 새로 만들고
// 있으면 그대로 재사용한다(중복 생성 금지).
export async function createClientWithWorkflow(db: SupabaseClient, input: CreateClientWithWorkflowInput) {
  const hospitalName = input.hospitalName.trim();
  if (!hospitalName) throw new Error("병원명 필수");

  const lookup = input.explicitlyNew
    ? { data: null, error: null }
    : await db.from("clients").select("id,hospital_name").ilike("hospital_name", hospitalName).limit(1).maybeSingle();
  const { data: existing, error: existingError } = lookup;
  if (existingError) throw new Error(`기존 고객 조회 실패: ${existingError.message}`);
  if (existing) {
    const activeRun = await ensureActiveClientWorkflow(db, existing, input);
    await ensurePortalAccess({ clientId: existing.id });
    if (activeRun?.id) await writeWorkflowCheckSafely(db, { workflowRunId: activeRun.id, key: "client_portal", done: true, by: "auto" });
    return { client: existing, run: activeRun, created: false };
  }

  const id = input.creationKey ? documentCreationId("customer-from-document", input.creationKey) : undefined;
  let { data: client, error } = await db.from("clients").insert({
    ...(id ? { id } : {}),
    hospital_name: hospitalName,
    contact_name: input.contactName || null,
    phone: input.phone || null,
    email: input.email || null,
    specialty: input.specialty || null,
    memo: input.memo || null,
  }).select("id,hospital_name").single();
  if (error?.code === "23505" && id) {
    const retry = await db.from("clients").select("id,hospital_name").eq("id", id).maybeSingle();
    client = retry.data;
    error = retry.error;
  }
  if (error || !client) throw new Error(error?.message || "고객 등록 실패");

  await emitOliviaEventSafely(db, {
    eventType: "customer.created",
    eventSource: input.eventSource || "clients_api",
    clientId: client.id,
    actorType: "admin",
    payload: { name: hospitalName, managerName: input.contactName || "", department: input.specialty || "" },
    deduplicationKey: createEventDeduplicationKey("customer.created", client.id),
  });

  const run = await ensureActiveClientWorkflow(db, client, input);

  // TODO(P1 transaction): client 생성 뒤 workflow/portal이 실패하면 현재는 부분 생성이 남을 수
  // 있다. 다만 실패를 성공으로 숨기지는 않으며 호출자에게 그대로 전달한다.

  await linkUnassignedPhotoGalleries(db, { clientId: client.id, hospitalName, workflowRunId: run?.id ?? null })
    .catch((linkError) => console.error("[clients] 기존 촬영 갤러리 연결 실패", linkError));

  await ensurePortalAccess({ clientId: client.id });
  if (run?.id) await writeWorkflowCheckSafely(db, { workflowRunId: run.id, key: "client_portal", done: true, by: "auto" });

  return { client, run, created: true };
}
