import type { SupabaseClient } from "@supabase/supabase-js";
import { documentCreationId } from "@/lib/clients/createClientWithWorkflow";
import { completeContiRunLink, DocumentLinkError, repairProjectDocumentLinks, type DocumentClientCandidate, type ProjectDocumentLink } from "@/lib/clients/documentLinking";
import { APPROVED_QUOTE_STATUSES } from "@/lib/clientWorkspace/quoteSelection";
import { CONTI_DEPARTMENT_LIST } from "@/lib/conti/departmentTaxonomy";
import { readShootDate } from "@/lib/conti/shootDays";
import { ACTIVE_WORKFLOW_STEP_KEYS, getWorkflowDisplayStepKey } from "@/lib/workflow";
import { buildNextAction, completeOpenStepTasksForManualSave, persistDocumentWorkflowEvidence } from "@/lib/workflowAutomation";
import { deriveWorkflowPosition, nextWorkflowCheck, normalizeWorkflowChecks, setWorkflowCheck, WORKFLOW_DOCUMENT_CHECKS } from "@/lib/workflowChecks";

type DocumentStep = keyof typeof WORKFLOW_DOCUMENT_CHECKS;
const documentSteps = Object.keys(WORKFLOW_DOCUMENT_CHECKS) as DocumentStep[];
const originalTypes = ["original", "original_photo", "raw"];
type Project = { id: string; client_id: string; status: string; [key: string]: unknown };
type Quote = Record<string, unknown>;

function text(value: unknown) { return typeof value === "string" ? value.trim() : ""; }

export function quoteProjectDetails(quote: Quote) {
  const form = quote.form_state as { specialty?: unknown; department?: unknown; customer?: { specialty?: unknown; department?: unknown; shootDate?: unknown } } | null;
  const explicit = [quote.specialty, quote.department, form?.specialty, form?.department, form?.customer?.specialty, form?.customer?.department].map(text).find(Boolean);
  const hospital = String(quote.hospital_name ?? "").normalize("NFKC").replace(/\s+/g, "");
  const department = CONTI_DEPARTMENT_LIST.filter(({ label }) => hospital.includes(label.replace(/\s/g, "")))
    .sort((a, b) => b.label.length - a.label.length)[0]?.label;
  return {
    specialty: explicit || department || "",
    shootDate: readShootDate(text(quote.shoot_date) || text(form?.customer?.shootDate)),
  };
}

export async function fillApprovedQuoteDetails(db: SupabaseClient, link: ProjectDocumentLink, quote: Quote) {
  const { specialty, shootDate } = quoteProjectDetails(quote);
  const writes = [];
  if (specialty) {
    writes.push((async () => {
      const client = await db.from("clients").select("specialty").eq("id", link.clientId).maybeSingle();
      if (client.error || !client.data || text(client.data.specialty)) return client;
      const update = db.from("clients").update({ specialty }).eq("id", link.clientId);
      return client.data.specialty == null ? update.is("specialty", null) : update.eq("specialty", client.data.specialty);
    })());
  }
  if (shootDate) {
    writes.push(db.from("workflow_runs").update({ shoot_date: shootDate }).eq("id", link.workflowRunId).eq("client_id", link.clientId).is("shoot_date", null));
  }
  const failed = (await Promise.all(writes)).find((result) => result.error);
  if (failed?.error) throw new Error(failed.error.message);
}

async function projectFacts(db: SupabaseClient, link: ProjectDocumentLink) {
  const scoped = (table: string, columns: string, owner: string) => db.from(table).select(columns)
    .eq("workflow_run_id", link.workflowRunId).eq(owner, link.clientId);
  const [quote, contract, canonicalConti, legacyConti, original, clientOriginal, otherProject] = await Promise.all([
    scoped("quotes", "*", "client_id").in("status", [...APPROVED_QUOTE_STATUSES]).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    scoped("contracts", "id", "client_id").limit(1).maybeSingle(),
    scoped("conti_runs", "id", "hospital_id").limit(1).maybeSingle(),
    scoped("conti_saves", "id", "client_id").limit(1).maybeSingle(),
    scoped("photo_galleries", "id,nas_link", "client_id").in("gallery_type", originalTypes).not("nas_link", "is", null).neq("nas_link", "").limit(1).maybeSingle(),
    db.from("clients").select("original_photos_link").eq("id", link.clientId).maybeSingle(),
    db.from("workflow_runs").select("id").eq("client_id", link.clientId).neq("id", link.workflowRunId).limit(1).maybeSingle(),
  ]);
  const error = [quote, contract, canonicalConti, legacyConti, original, clientOriginal, otherProject].find((result) =>
    result.error && result.error.code !== "PGRST205" && result.error.code !== "42P01",
  )?.error;
  if (error) throw new Error(error.message);
  return {
    quote: quote.data as Quote | null,
    contract: Boolean(contract.data),
    conti: Boolean(canonicalConti.data || legacyConti.data),
    shooting: Boolean(original.data || (!otherProject.data && text(clientOriginal.data?.original_photos_link))),
  };
}

function stageIndex(value: unknown) {
  const key = getWorkflowDisplayStepKey(text(value));
  return key ? ACTIVE_WORKFLOW_STEP_KEYS.indexOf(key) : -1;
}

async function markDocumentStepRuns(db: SupabaseClient, runId: string, done: DocumentStep[], now: string) {
  if (!done.length) return;
  const result = await db.from("workflow_step_runs").select("id,step_key,status").eq("workflow_run_id", runId).in("step_key", done);
  if (result.error) throw new Error(result.error.message);
  await Promise.all(done.map(async (stepKey) => {
    const rows = (result.data ?? []).filter((row) => row.step_key === stepKey);
    if (rows.length && rows.every(({ status }) => status === "completed")) return;
    await completeOpenStepTasksForManualSave(db, runId, stepKey);
    const fields = { status: "completed", completed_at: now, updated_at: now };
    const write = rows.length
      ? await db.from("workflow_step_runs").update(fields).in("id", rows.map(({ id }) => id)).neq("status", "completed")
      : await db.from("workflow_step_runs").insert({
        ...fields, id: documentCreationId("workflow-document-step", [runId, stepKey].join("/")),
        workflow_run_id: runId, step_key: stepKey, started_at: now,
      });
    if (write.error && write.error.code !== "23505") throw new Error(write.error.message);
  }));
}

export async function syncProjectDocumentWorkflow(db: SupabaseClient, link: ProjectDocumentLink) {
  const facts = await projectFacts(db, link);
  const done = documentSteps.filter((step) => Boolean(facts[step]));
  if (facts.quote) await fillApprovedQuoteDetails(db, link, facts.quote);

  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: run, error } = await db.from("workflow_runs").select("*").eq("id", link.workflowRunId).eq("client_id", link.clientId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!run) throw new Error("촬영 건을 찾지 못했습니다.");
    if (!done.length || run.status !== "active") return run as Project;
    let checks = normalizeWorkflowChecks(run.checks);
    const at = new Date(Math.max(Date.now(), (Date.parse(run.updated_at ?? "") || 0) + 1)).toISOString();
    let changed = false;
    const keys: string[] = done.map((step) => WORKFLOW_DOCUMENT_CHECKS[step]);
    if (facts.conti) keys.push("conti_made");
    if (facts.shooting) keys.push("shot");
    for (const key of keys) {
      if (checks[key]?.done) continue;
      checks = setWorkflowCheck({ checks, key, done: true, by: "auto", at });
      changed = true;
    }
    const inferred = deriveWorkflowPosition(checks).currentStepKey;
    const target = stageIndex(inferred) > stageIndex(run.current_step_key) ? inferred : run.current_step_key;
    if (!changed && target === run.current_step_key) {
      await markDocumentStepRuns(db, link.workflowRunId, done, at);
      return run as Project;
    }

    const saved = await persistDocumentWorkflowEvidence(db, {
      runId: link.workflowRunId, previousStep: run.current_step_key, previousUpdate: run.updated_at,
      target, checks, nextAction: nextWorkflowCheck(checks, target)?.nextActionLabel ?? buildNextAction(target), updatedAt: at,
    });
    if (saved) {
      await markDocumentStepRuns(db, link.workflowRunId, done, at);
      return saved as Project;
    }
  }
  throw new Error("촬영 건 진행 상태가 변경되었습니다. 다시 시도해 주세요.");
}

export async function reconcileClientDocuments(db: SupabaseClient, client: DocumentClientCandidate, project: Project | null, allowNewProject = false) {
  if (!project && !allowNewProject) return { project: null, unlinked: [] };
  const repaired = await repairProjectDocumentLinks(db, client, project);
  return {
    unlinked: repaired.unlinked,
    project: repaired.project
      ? await syncProjectDocumentWorkflow(db, { clientId: client.id, workflowRunId: repaired.project.id })
      : null,
  };
}

export async function syncAfterDocumentSave(db: SupabaseClient, link: ProjectDocumentLink) {
  try {
    const [client, project] = await Promise.all([
      db.from("clients").select("id,hospital_name").eq("id", link.clientId).maybeSingle(),
      db.from("workflow_runs").select("*").eq("id", link.workflowRunId).eq("client_id", link.clientId).maybeSingle(),
    ]);
    if (client.error || project.error) throw new Error(client.error?.message || project.error?.message);
    if (client.data && project.data) await reconcileClientDocuments(db, client.data, project.data as Project);
    return true;
  } catch (error) {
    console.error("[document-workflow] 저장 후 촬영 건 갱신 실패", error);
    return false;
  }
}

export async function syncSavedContiRun(db: SupabaseClient, runId: string) {
  try {
    const result = await db.from("conti_runs").select("*").eq("id", runId).maybeSingle();
    if (result.error) throw new Error(result.error.message);
    if (!result.data) return false;
    const link = await completeContiRunLink(db, result.data);
    if (!link) return false;
    return syncAfterDocumentSave(db, link);
  } catch (error) {
    if (!(error instanceof DocumentLinkError && error.candidates)) {
      console.error("[document-workflow] 콘티 저장 후 촬영 건 갱신 실패", error);
    }
    return false;
  }
}
