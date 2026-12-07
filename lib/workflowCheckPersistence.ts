import type { SupabaseClient } from "@supabase/supabase-js";
import { ACTIVE_WORKFLOW_STEP_KEYS, getWorkflowDisplayStepKey } from "@/lib/workflow";
import {
  deriveWorkflowPosition,
  effectiveWorkflowChecks,
  hasDocumentWorkflowChecks,
  nextWorkflowCheck,
  setWorkflowCheck,
  type WorkflowCheckActor,
  type WorkflowChecksState,
} from "@/lib/workflowChecks";

export async function writeWorkflowCheck(
  db: SupabaseClient,
  input: {
    workflowRunId: string;
    key: string;
    done: boolean;
    by: WorkflowCheckActor;
    at?: string;
    label?: string;
  },
) {
  const { data: run, error: readError } = await db
    .from("workflow_runs")
    .select("id,checks,current_step_key,status,completed_at,updated_at")
    .eq("id", input.workflowRunId)
    .maybeSingle();
  if (readError) throw new Error(readError.message);
  if (!run) throw new Error("촬영 건을 찾지 못했습니다.");

  const current = effectiveWorkflowChecks({
    checks: run.checks,
    currentStepKey: run.current_step_key,
    status: run.status,
  });
  const checks = setWorkflowCheck({ ...input, checks: current });
  return persistWorkflowChecks(db, run.id, checks, run);
}

export async function writeWorkflowCheckSafely(
  db: SupabaseClient,
  input: Parameters<typeof writeWorkflowCheck>[1],
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    await writeWorkflowCheck(db, input);
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn("[workflow-check] 자동 체크 기록 실패", { key: input.key, workflowRunId: input.workflowRunId, message });
    return { ok: false, error: message };
  }
}

export async function writeWorkflowChecks(
  db: SupabaseClient,
  input: {
    workflowRunId: string;
    updates: Array<{ key: string; done: boolean; by: WorkflowCheckActor; at?: string; label?: string }>;
  },
) {
  const { data: run, error: readError } = await db
    .from("workflow_runs")
    .select("id,checks,current_step_key,status,completed_at,updated_at")
    .eq("id", input.workflowRunId)
    .maybeSingle();
  if (readError) throw new Error(readError.message);
  if (!run) throw new Error("촬영 건을 찾지 못했습니다.");

  let checks = effectiveWorkflowChecks({ checks: run.checks, currentStepKey: run.current_step_key, status: run.status });
  for (const update of input.updates) checks = setWorkflowCheck({ ...update, checks });
  return persistWorkflowChecks(db, run.id, checks, run);
}

type WorkflowCheckVersion = {
  current_step_key?: string | null;
  status?: string | null;
  updated_at?: string | null;
  completed_at?: string | null;
};

export async function persistWorkflowChecks(
  db: SupabaseClient, workflowRunId: string, checks: WorkflowChecksState, current?: WorkflowCheckVersion,
) {
  const position = deriveWorkflowPosition(checks);
  const hasDocuments = hasDocumentWorkflowChecks(checks);
  const storedStep = current?.current_step_key ?? "";
  const displayed = getWorkflowDisplayStepKey(storedStep);
  const currentStep = hasDocuments && displayed && ACTIVE_WORKFLOW_STEP_KEYS.indexOf(displayed) > ACTIVE_WORKFLOW_STEP_KEYS.indexOf(position.currentStepKey)
    ? storedStep : position.currentStepKey;
  const status = hasDocuments && current?.status && current.status !== "active" ? current.status : position.status;
  const next = nextWorkflowCheck(checks, currentStep);
  const now = new Date(Math.max(Date.now(), (Date.parse(current?.updated_at ?? "") || 0) + 1)).toISOString();
  const patch = {
    checks,
    current_step_key: currentStep,
    status,
    next_action: status === "completed" ? "전체 워크플로우 완료" : next?.nextActionLabel ?? null,
    completed_at: status === "completed" ? current?.completed_at ?? now : null,
    updated_at: now,
  };
  let update = db.from("workflow_runs").update(patch).eq("id", workflowRunId);
  const version = current?.updated_at;
  if (version !== undefined) {
    update = version === null ? update.is("updated_at", null) : update.eq("updated_at", version);
  }
  const selection = update.select("id,checks,current_step_key,status,completed_at,updated_at");
  const { data, error } = await (version === undefined ? selection.single() : selection.maybeSingle());
  if (error) throw new Error(error.message);
  if (!data) throw new Error("촬영 건 진행 상태가 변경되었습니다. 다시 시도해 주세요.");
  return data;
}
