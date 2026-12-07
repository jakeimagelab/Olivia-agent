import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { ensureActiveClientWorkflow } from "@/lib/clients/createClientWithWorkflow";
import { isMissingColumnError } from "@/lib/dbErrors";
import { normalizeSearchText } from "@/lib/olivia/nameSearch";
import { isPcrmUuid } from "@/lib/pcrm/validation";

const PAGE_SIZE = 500;
const clientColumns = "id,hospital_name,contact_name,phone";
const DOCUMENT_TABLES = {
  contracts: { owner: "client_id", label: "계약서" },
  conti_saves: { owner: "client_id", label: "촬영 콘티" },
  conti_runs: { owner: "hospital_id", label: "촬영 콘티" },
} as const;

export type LinkableDocumentTable = keyof typeof DOCUMENT_TABLES;
export type DocumentClientCandidate = { id: string; hospital_name: string; contact_name?: string | null; phone?: string | null };
export type ProjectDocumentLink = { clientId: string; workflowRunId: string };
export type UnlinkedProjectDocument = { id: string; table: LinkableDocumentTable; label: string; title: string };
type LinkOwner = { clientId?: string | null; workflowRunId?: string | null };
type WorkflowRun = { id: string; client_id: string; status: string; [key: string]: unknown };
type LinkableRow = Record<string, unknown> & { id: string; workflow_run_id?: string | null };

export class DocumentLinkError extends Error {
  constructor(message: string, readonly status: number, readonly candidates?: DocumentClientCandidate[]) {
    super(message);
  }
}

export function documentLinkErrorResponse(error: unknown) {
  if (!(error instanceof DocumentLinkError)) return null;
  return NextResponse.json({
    ok: false,
    error: error.message,
    ...(error.candidates ? { requiresClientChoice: true, candidates: error.candidates } : {}),
  }, { status: error.status });
}

function nameParts(value: unknown) {
  const text = String(value ?? "").normalize("NFKC");
  const base = normalizeSearchText(text.replace(/\([^()]*\)|\[[^\[\]]*\]/g, ""));
  const normalized = normalizeSearchText(text.replace(/[()[\]]/g, ""));
  return { base, normalized };
}

export function sameDocumentHospitalName(left: unknown, right: unknown): boolean {
  const a = nameParts(left);
  const b = nameParts(right);
  if (!a.normalized || !b.normalized) return false;
  return a.normalized === b.normalized
    || Boolean(a.base && a.base === b.base && (a.base === a.normalized || b.base === b.normalized));
}

async function listDocumentClients(db: SupabaseClient) {
  const clients: DocumentClientCandidate[] = [];
  for (let start = 0; ; start += PAGE_SIZE) {
    const result = await db.from("clients").select(clientColumns).order("id").range(start, start + PAGE_SIZE - 1);
    if (result.error) throw new Error(result.error.message);
    clients.push(...(result.data as DocumentClientCandidate[]));
    if (result.data.length < PAGE_SIZE) return clients;
  }
}

export async function findDocumentClients(db: SupabaseClient, hospitalName: unknown) {
  if (!nameParts(hospitalName).normalized) return [];
  return (await listDocumentClients(db)).filter((client) => sameDocumentHospitalName(client.hospital_name, hospitalName));
}

async function readDocumentClient(db: SupabaseClient, clientId: string) {
  if (!isPcrmUuid(clientId)) throw new DocumentLinkError("고객 ID를 확인해 주세요.", 400);
  const result = await db.from("clients").select(clientColumns).eq("id", clientId).maybeSingle();
  if (result.error) throw new Error(result.error.message);
  if (!result.data) throw new DocumentLinkError("고객을 찾을 수 없습니다.", 404);
  return result.data as DocumentClientCandidate;
}

export async function resolveProjectDocumentLink(db: SupabaseClient, input: {
  hospitalName?: unknown;
  requestedClientId?: unknown;
  requestedRunId?: unknown;
  current?: LinkOwner;
}): Promise<ProjectDocumentLink> {
  const previous = input.current;
  const requestedClientId = typeof input.requestedClientId === "string" ? input.requestedClientId.trim() : "";
  const requestedRunId = typeof input.requestedRunId === "string" ? input.requestedRunId.trim() : "";
  if ((previous?.clientId && requestedClientId && previous.clientId !== requestedClientId)
    || (previous?.workflowRunId && requestedRunId && previous.workflowRunId !== requestedRunId)) {
    throw new DocumentLinkError("이미 다른 고객이나 촬영 건에 연결된 문서입니다.", 409);
  }

  const clientId = previous?.clientId || requestedClientId;
  const runId = previous?.workflowRunId || requestedRunId;
  if (runId) {
    if (!isPcrmUuid(runId)) throw new DocumentLinkError("촬영 건 ID를 확인해 주세요.", 400);
    const result = await db.from("workflow_runs").select("id,client_id").eq("id", runId).maybeSingle();
    if (result.error) throw new Error(result.error.message);
    const owner = result.data?.client_id;
    if (!owner || (clientId && clientId !== owner)) {
      throw new DocumentLinkError("선택한 고객의 촬영 건을 확인하지 못했습니다.", 409);
    }
    return { clientId: owner, workflowRunId: runId };
  }

  let client: DocumentClientCandidate;
  if (clientId) client = await readDocumentClient(db, clientId);
  else {
    const candidates = await findDocumentClients(db, input.hospitalName);
    if (candidates.length !== 1) throw new DocumentLinkError("어느 고객의 문서인가요?", 409, candidates);
    client = candidates[0];
  }

  const active = await ensureActiveClientWorkflow(db, client, { eventSource: "document_linking" });
  return { clientId: client.id, workflowRunId: active.id };
}

function documentHospitalName(table: LinkableDocumentTable, row: LinkableRow) {
  if (row.hospital_name && row.hospital_name !== "병원명 없음") return row.hospital_name;
  if (table !== "conti_runs") return "";
  const websiteName = (row.source_info as { hospitalName?: string } | null)?.hospitalName;
  const title = (row.studio_state as { importTitle?: string } | null)?.importTitle;
  return websiteName || title?.replace(/\s*(?:촬영\s*)?콘티\s*$/, "") || "";
}

function describeDocument(table: LinkableDocumentTable, row: LinkableRow): UnlinkedProjectDocument {
  const label = DOCUMENT_TABLES[table].label;
  const display = row.title || (row.studio_state as { importTitle?: string } | null)?.importTitle || documentHospitalName(table, row);
  return { id: row.id, table, label, title: String(display || label) };
}

export function isLinkableDocumentTable(value: unknown): value is LinkableDocumentTable {
  return typeof value === "string" && Object.hasOwn(DOCUMENT_TABLES, value);
}

function queryUnlinkedDocuments(db: SupabaseClient, table: LinkableDocumentTable, clientId: string, runId: string | null, start: number, columns: string) {
  const owner = DOCUMENT_TABLES[table].owner;
  let query = db.from(table).select(columns).or(`${owner}.is.null,${owner}.eq.${clientId}`);
  query = runId
    ? query.or(`workflow_run_id.is.null,and(workflow_run_id.eq.${runId},${owner}.is.null)`)
    : query.is("workflow_run_id", null);
  return query.order("id").range(start, start + PAGE_SIZE - 1);
}

async function readUnlinkedDocuments(db: SupabaseClient, table: LinkableDocumentTable, clientId: string, runId: string | null) {
  const owner = DOCUMENT_TABLES[table].owner;
  let columns = `id,hospital_name,${owner},workflow_run_id`;
  if (table === "contracts") columns += ",source_quote_id";
  if (table === "conti_saves") columns += ",title";
  if (table === "conti_runs") columns += ",studio_state,source_info,legacy_save_id";
  const rows: LinkableRow[] = [];
  for (let start = 0; ; start += PAGE_SIZE) {
    let result = await queryUnlinkedDocuments(db, table, clientId, runId, start, columns);
    if (table === "conti_runs" && columns !== "*" && isMissingColumnError(result.error)) {
      columns = "*";
      result = await queryUnlinkedDocuments(db, table, clientId, runId, start, columns);
    }
    if (result.error?.code === "PGRST205" || result.error?.code === "42P01") return rows;
    if (result.error) throw new Error(result.error.message);
    rows.push(...(result.data as unknown as LinkableRow[]));
    if (result.data.length < PAGE_SIZE) return rows;
  }
}

async function setMissingDocumentLink(db: SupabaseClient, table: LinkableDocumentTable, row: LinkableRow, link: ProjectDocumentLink) {
  const owner = DOCUMENT_TABLES[table].owner;
  if ((row[owner] && row[owner] !== link.clientId)
    || (row.workflow_run_id && row.workflow_run_id !== link.workflowRunId)) return false;
  const patch = { ...(!row[owner] ? { [owner]: link.clientId } : {}), ...(!row.workflow_run_id ? { workflow_run_id: link.workflowRunId } : {}) };
  if (!Object.keys(patch).length) return true;
  let query = db.from(table).update(patch).eq("id", row.id);
  query = row[owner] ? query.eq(owner, row[owner]) : query.is(owner, null);
  query = row.workflow_run_id ? query.eq("workflow_run_id", row.workflow_run_id) : query.is("workflow_run_id", null);
  const result = await query.select("id").maybeSingle();
  if (result.error) throw new Error(result.error.message);
  return Boolean(result.data);
}

export async function completeContiRunLink(db: SupabaseClient, row: LinkableRow) {
  const current = { clientId: row.hospital_id as string | null, workflowRunId: row.workflow_run_id };
  if (current.clientId && current.workflowRunId) return { clientId: current.clientId, workflowRunId: current.workflowRunId };

  const link = await resolveProjectDocumentLink(db, {
    current, hospitalName: documentHospitalName("conti_runs", row),
  });
  return await setMissingDocumentLink(db, "conti_runs", row, link) ? link : null;
}

async function storedSourceLink(db: SupabaseClient, table: LinkableDocumentTable, row: LinkableRow): Promise<LinkOwner | null> {
  if (table !== "contracts" || !row.source_quote_id) return null;
  const quote = await db.from("quotes").select("client_id,workflow_run_id").eq("id", row.source_quote_id).maybeSingle();
  if (quote.error) throw new Error(quote.error.message);
  return quote.data ? { clientId: quote.data.client_id, workflowRunId: quote.data.workflow_run_id } : null;
}

export async function repairProjectDocumentLinks(db: SupabaseClient, client: DocumentClientCandidate, project: WorkflowRun | null) {
  if (project && (project.client_id !== client.id || project.status !== "active")) return { project, unlinked: [] as UnlinkedProjectDocument[] };
  const tables = Object.keys(DOCUMENT_TABLES) as LinkableDocumentTable[];
  const grouped = await Promise.all(tables.map((table) => readUnlinkedDocuments(db, table, client.id, project?.id ?? null)));
  const relevant = tables.flatMap((table, index) => grouped[index].flatMap((row) => {
    const owner = row[DOCUMENT_TABLES[table].owner];
    const name = documentHospitalName(table, row);
    return owner === client.id || row.workflow_run_id && row.workflow_run_id === project?.id || sameDocumentHospitalName(name, client.hospital_name)
      ? [{ table, row, name, verified: owner === client.id || Boolean(row.workflow_run_id) }]
      : [];
  }));
  if (!relevant.length) return { project, unlinked: [] as UnlinkedProjectDocument[] };
  const directory = relevant.some((entry) => !entry.verified) ? await listDocumentClients(db) : [];
  const unlinked: UnlinkedProjectDocument[] = [];
  // Link rows one at a time so a collision never leaves an unrelated document assigned.
  for (const { table, row, name, verified } of relevant) {
    const source = await storedSourceLink(db, table, row);
    if ((source?.clientId && source.clientId !== client.id) || (source?.workflowRunId && source.workflowRunId !== project?.id)) continue;
    if (!verified && directory.filter((candidate) => sameDocumentHospitalName(name, candidate.hospital_name)).length !== 1) {
      unlinked.push(describeDocument(table, row));
      continue;
    }
    project ??= await ensureActiveClientWorkflow(db, client, { eventSource: "document_linking" }) as WorkflowRun;
    await setMissingDocumentLink(db, table, row, { clientId: client.id, workflowRunId: project.id });
  }
  return { project, unlinked };
}

export async function linkUnassignedProjectDocument(db: SupabaseClient, table: LinkableDocumentTable, documentId: string, input: ProjectDocumentLink) {
  const result = await db.from(table).select("*").eq("id", documentId).maybeSingle();
  if (result.error) throw new Error(result.error.message);
  if (!result.data) throw new DocumentLinkError("연결할 문서를 찾지 못했습니다.", 404);
  const row = result.data as LinkableRow;
  const client = await readDocumentClient(db, input.clientId);
  const owner = row[DOCUMENT_TABLES[table].owner] as string | null;
  if (!owner && !row.workflow_run_id && !sameDocumentHospitalName(documentHospitalName(table, row), client.hospital_name)) {
    throw new DocumentLinkError("이 고객의 연결 후보 문서가 아닙니다.", 409);
  }
  const source = await storedSourceLink(db, table, row);
  const link = await resolveProjectDocumentLink(db, {
    requestedClientId: input.clientId,
    requestedRunId: input.workflowRunId,
    current: { clientId: owner || source?.clientId, workflowRunId: row.workflow_run_id || source?.workflowRunId },
  });
  if (!await setMissingDocumentLink(db, table, row, link)) {
    throw new DocumentLinkError("문서의 연결 정보가 변경되었습니다. 고객 화면을 다시 열어 주세요.", 409);
  }
  return link;
}
