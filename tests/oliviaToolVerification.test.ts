import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/olivia/documents/temporaryDocuments", () => ({
  registerTemporaryDocument: vi.fn(async (_db, input: any) => ({ temporaryDocument: { id: `temp-${input.sourceId}`, status: input.clientId ? "linked" : "pending_review", client_id: input.clientId ?? null, workflow_run_id: input.workflowRunId ?? null }, clientResolution: input.clientId ? "existing" : "pending" })),
  findExactDocumentClient: vi.fn(async () => null),
  getTemporaryDocument: vi.fn(), listTemporaryDocuments: vi.fn(), linkTemporaryDocumentsForHospital: vi.fn(), temporaryDocumentRoute: vi.fn(), updateTemporaryDocumentStatus: vi.fn(),
}));
vi.mock("@/lib/clientPortal", () => ({
  ensurePortalAccess: vi.fn(),
  logPortalEvent: vi.fn(async () => ({ id: "event-1" })),
}));

// Agent 실행 구조 개편(2026-08-31) — toolExecutor.ts를 domain executor로 쪼개고
// OliviaToolResult에 verification을 추가한 작업의 회귀 테스트. "실행했다고 생각함"이 아니라
// "실제 결과를 확인함"을 검증한다(스펙 §29 A-E) — 실제 DB round-trip이 성공/실패했을 때
// verification 필드가 진짜 상태를 반영하는지, 그리고 verification이 없는 기존 legacy tool도
// 여전히 정상 동작하는지를 함께 본다.

const quoteRow: Record<string, unknown> = {
  id: "quote-1",
  hospital_name: "유진스의원",
  quote_number: "Q-1",
  items: [{ id: "item-1", name: "기본형", unitPrice: 100000, qty: 1, subtotal: 100000, detail: "", note: "" }],
  form_state: {},
  total_amount: 100000,
  discount_amount: 0,
  client_id: "client-1",
  workflow_run_id: "project-1",
  status: "published",
};

let contractRow: Record<string, unknown> | null = null;

let quoteUpdateResult: { data: Record<string, unknown> | null; error: { message: string } | null } = {
  data: { ...quoteRow, total_amount: 200000 },
  error: null,
};

vi.mock("@/lib/supabase", () => ({
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      if (table === "quotes") {
        const brandQuery = {
          eq: () => brandQuery,
          order: () => brandQuery,
          limit: () => brandQuery,
          maybeSingle: async () => ({ data: null, error: null }),
        };
        return {
          select: (columns?: string) => columns === "form_state"
            ? brandQuery
            : {
              eq: () => ({ maybeSingle: async () => ({ data: quoteRow, error: null }) }),
              order: () => ({ limit: () => ({ eq: (_field: string, name: string) => ({
                maybeSingle: async () => ({ data: name === quoteRow.hospital_name ? quoteRow : null, error: null }),
              }) }) }),
            },
          update: () => ({ eq: () => ({ select: () => ({ single: async () => quoteUpdateResult }) }) }),
        };
      }
      if (table === "clients") {
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
      }
      if (table === "workflow_runs") {
        const query = { eq: () => query, order: () => query, limit: () => query, maybeSingle: async () => ({ data: null, error: null }) };
        return { select: () => query };
      }
      if (table === "contracts") {
        const query = {
          select: () => query,
          eq: () => query,
          order: () => query,
          limit: () => query,
          insert: (payload: Record<string, unknown>) => {
            contractRow = { id: "contract-real-1", ...payload };
            return query;
          },
          single: async () => ({ data: contractRow, error: null }),
          maybeSingle: async () => ({ data: contractRow, error: null }),
        };
        return query;
      }
      throw new Error(`unexpected table in test mock: ${table}`);
    },
  }),
}));

const fuzzyNameSearchMock = vi.fn(async (...args: any[]) => {
  void args;
  return [] as any[];
});
vi.mock("@/lib/olivia/nameSearch", () => ({
  fuzzyNameSearch: (...args: any[]) => fuzzyNameSearchMock(...args),
  fuzzyNameSearchOne: vi.fn(async () => null),
  fuzzyIncludes: (target: unknown, query: unknown) => String(target ?? "").includes(String(query ?? "")),
  normalizeSearchText: (value: unknown) => String(value ?? "").toLowerCase(),
  normalizeHospitalNameLoose: (value: unknown) => String(value ?? "").toLowerCase(),
}));

vi.mock("@/lib/olivia/memory/repository", () => ({
  listActiveMemories: vi.fn(async () => [] as any[]),
  recordMemoryOutcome: vi.fn(async () => {}),
}));

vi.mock("@/lib/clients/createClientWithWorkflow", () => ({
  createClientWithWorkflow: vi.fn(async () => ({ client: { id: "new-client-1", hospital_name: "유진스의원" }, run: { id: "new-run-1" }, created: true })),
}));

vi.mock("@/lib/olivia/crud/executor", () => ({
  executeOliviaCrud: vi.fn(async (_db: unknown, request: any) => {
    if (request.domain === "quote") {
      return {
        recordId: "quote-real-1",
        record: { id: "quote-real-1", hospital_name: request.data.hospitalName, total_amount: request.data.totalAmount, client_id: request.data.clientId ?? null, workflow_run_id: request.data.workflowRunId ?? null },
        domain: request.domain, operation: request.operation, message: "견적서 생성이 완료되었습니다.",
      };
    }
    if (request.domain === "contract") {
      return {
        recordId: "contract-real-1",
        record: { id: "contract-real-1", hospital_name: request.data.hospitalName, client_id: null, workflow_run_id: null },
        domain: request.domain, operation: request.operation, message: "계약서 생성이 완료되었습니다.",
      };
    }
    throw new Error(`unexpected domain in test mock: ${request.domain}`);
  }),
}));

const linkDocumentToClientMock = vi.fn(async (...args: any[]) => {
  void args;
  return { action: "done", message: "못 찾았어요" } as Record<string, unknown>;
});
vi.mock("@/lib/olivia/tools/documentLink", () => ({
  linkDocumentToClient: (...args: any[]) => linkDocumentToClientMock(...args),
}));

vi.mock("@/lib/olivia/tools/calendar", () => ({
  listCalendarTasks: vi.fn(async () => [] as any[]),
  addCalendarTask: vi.fn(async () => ({ id: "task-1", date: "2026-09-01", title: "미팅", completed: false })),
  getCalendarTask: vi.fn(async () => ({ id: "task-1", date: "2026-09-01", title: "미팅", completed: false })),
  updateCalendarTask: vi.fn(async () => ({ id: "task-1", date: "2026-09-01", title: "미팅", completed: false })),
  deleteCalendarTask: vi.fn(async () => ({ id: "trash-1", source_id: "task-1" })),
  resolveCalendarTaskId: vi.fn(async () => "task-1"),
}));

import { executeAgentTool, OLIVIA_V2_TOOLS, runTool } from "@/lib/olivia/v2/toolExecutor";
import { executeOliviaCrud } from "@/lib/olivia/crud/executor";
import { fromLegacyResult } from "@/lib/olivia/v2/toolExecutors/common";
import type { OliviaContextSnapshot } from "@/lib/olivia/v2/types";

const baseContext: OliviaContextSnapshot = { recentActions: [], revision: 0, currentRequestText: "유진스의원 견적서\n프로필촬영 35만원" };
const quoteWorkspaceContext: OliviaContextSnapshot = { ...baseContext, activeWorkspace: "quote", activeResourceId: "quote-1" };

function call(name: string, input: Record<string, unknown>, context: OliviaContextSnapshot = baseContext) {
  return executeAgentTool({ id: `${name}-call`, name, arguments: JSON.stringify(input) }, context);
}

describe("Tool 실행 결과 Verification (Agent 실행 구조 개편, 2026-08-31)", () => {
  beforeEach(() => {
    fuzzyNameSearchMock.mockReset().mockResolvedValue([]);
    linkDocumentToClientMock.mockReset().mockResolvedValue({ action: "done", message: "못 찾았어요" });
    quoteUpdateResult = { data: { ...quoteRow, total_amount: 200000 }, error: null };
    contractRow = null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("A. create_quote는 저장하지 않고 apply_quote_create 승인 후에만 DB 결과를 반영한다", async () => {
    const prepared = await call("create_quote", { brand: null });
    expect(prepared.result).toMatchObject({ success: true, data: { approvalRequired: true }, verification: { persisted: false } });
    const approval = prepared.uiActions.find((action) => action.type === "REQUEST_APPROVAL");
    expect(approval).toMatchObject({ type: "REQUEST_APPROVAL", toolName: "apply_quote_create" });
    if (!approval || approval.type !== "REQUEST_APPROVAL") throw new Error("approval missing");
    const execution = await call(approval.toolName, approval.toolInput);
    expect(execution.result.data?.quoteId).toBe("quote-real-1");
    expect(execution.result.verification?.persisted).toBe(true);
    expect(execution.result.verification?.resourceExists).toBe(true);
  });

  it("A-2. 견적 마법사는 노출하거나 실행하지 않고 원문 파서 create_quote만 쓴다", async () => {
    expect(OLIVIA_V2_TOOLS.some((tool) => tool.name === "start_quote_wizard")).toBe(false);
    await expect(runTool("start_quote_wizard", {}, baseContext)).rejects.toThrow("지원하지 않는 Olivia 작업이에요.");
  });

  it.each(["hermes", "rules"] as const)("JDCS 확인 카드의 %s 판독 결과를 승인 시 실제 저장 인자로 사용한다", async (engine) => {
    vi.stubEnv("HERMES_BASE_URL", "https://hermes.example.test");
    vi.stubEnv("HERMES_API_SECRET", "test-only");
    const read = vi.fn<typeof fetch>();
    if (engine === "rules") read.mockRejectedValue(new TypeError("offline"));
    else read.mockResolvedValue(Response.json({ content: JSON.stringify({
      clientName: "JDCS", titleTopic: null, isEvent: false, contactName: null, phone: null, email: null, blankContact: true,
      shootDate: "2026-12-06", items: [{ name: "인테리어 촬영", details: ["외관 촬영"], amount: 850_000, quantity: 1, free: false }],
      fixedTotal: null, itemPricesHidden: false, vatIncluded: false, depositRate: 0, discount: null, roundDownUnit: null,
      brandExplicit: null, unreadLines: [], uncertain: [],
    }) }));
    vi.stubGlobal("fetch", read);
    const context = {
      ...baseContext,
      currentRequestText: "JDCS 삼성전자(시흥) 인테리어 촬영 / 고객명 JDCS / 촬영일 12월 6일 / 촬영내용 인테리어 및 외관 촬영 / 촬영비 85만원 / 부가세별도 / 잔금 100%",
    };
    const create = vi.mocked(executeOliviaCrud);
    create.mockClear();
    const prepared = await call("create_quote", { brand: null }, context);
    expect(prepared.result).toMatchObject({ success: true, data: { readerEngine: engine, brand: "jakeimage" }, verification: { persisted: false } });
    expect(create).not.toHaveBeenCalled();
    const approval = prepared.uiActions.find((action) => action.type === "REQUEST_APPROVAL");
    if (!approval || approval.type !== "REQUEST_APPROVAL") throw new Error("approval missing");
    const requestsBeforeApproval = read.mock.calls.length;
    const execution = await call(approval.toolName, approval.toolInput, context);
    expect(read).toHaveBeenCalledTimes(requestsBeforeApproval);
    expect(execution.result).toMatchObject({ success: true, verification: { persisted: true } });
    expect(create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      operation: "create", domain: "quote", data: expect.objectContaining({
        hospitalName: "JDCS", title: "JDCS 브랜드촬영(인테리어) 견적서", supplyAmount: 850_000, vat: 85_000,
        depositRate: 0, balanceAmount: 935_000,
      }),
    }));
  });

  it("C. link_document_to_client — 연결 대상을 못 찾으면 기존 success 메시지는 유지하되 verification.linked=false로 실패를 숨기지 않는다", async () => {
    linkDocumentToClientMock.mockResolvedValueOnce({ action: "done", message: "일치하는 자료를 못 찾았어요." });
    const execution = await call("link_document_to_client", { documentType: "conti", documentQuery: "없는병원", clientName: "아무의원" });
    expect(execution.result.success).toBe(true);
    expect(execution.result.verification?.linked).toBe(false);
  });

  it("C-2. link_document_to_client — 실제로 연결되면 verification.linked=true다", async () => {
    linkDocumentToClientMock.mockResolvedValueOnce({ action: "done", message: "연결했어요", documentId: "doc-1", clientName: "유진스의원" });
    const execution = await call("link_document_to_client", { documentType: "conti", documentQuery: "유진스의원", clientName: "유진스의원" });
    expect(execution.result.success).toBe(true);
    expect(execution.result.verification?.linked).toBe(true);
    expect(execution.result.verification?.persisted).toBe(true);
  });

  it("D. DB update가 실패하면 success=false이고 verification.persisted는 true가 아니다(LLM이 계산한 값을 믿지 않는다)", async () => {
    quoteUpdateResult = { data: null, error: { message: "DB 오류" } };
    const execution = await call(
      "update_quote_item",
      { selector: "기본형", position: null, amount: 200000, quantity: null, description: null, note: null },
      quoteWorkspaceContext,
    );
    expect(execution.result.success).toBe(false);
    expect(execution.result.verification?.persisted).not.toBe(true);
    expect(execution.result.verification?.executed).toBe(false);
  });

  it("E. verification이 없는 기존 legacy 결과(calendar_list)도 정상 동작한다 — 새 필드가 optional이라 하위호환된다", async () => {
    const execution = await call("calendar_list", { date: "2026-09-01" });
    expect(execution.result.success).toBe(true);
    expect(execution.result.verification).toBeUndefined();
  });

  it("F. legacy executor의 명시적 실패를 success로 변환하지 않는다", () => {
    expect(fromLegacyResult("legacy", { action: "blocked", message: "승인이 필요해요." })).toMatchObject({
      success: false,
      error: "승인이 필요해요.",
    });
    expect(fromLegacyResult("legacy", { action: "done", message: "처리 실패", success: false, error: "DB 오류" })).toMatchObject({
      success: false,
      error: "DB 오류",
    });
    expect(fromLegacyResult("legacy", { action: "done", message: "승인 대기", blocked: true })).toMatchObject({
      success: false,
      code: "BLOCKED",
    });
  });
});

describe("Tool Dispatch — 이름→domain executor 연결이 분리 후에도 그대로다(구조 개편 §30)", () => {
  beforeEach(() => {
    fuzzyNameSearchMock.mockReset().mockResolvedValue([]);
  });

  it('"create_quote"는 quote executor로 라우팅되어 저장 전 승인 데이터를 반환한다', async () => {
    const execution = await call("create_quote", { brand: null });
    expect(execution.result.data).toMatchObject({ approvalRequired: true, brand: "photoclinic" });
    expect(execution.result.data?.quoteId).toBeUndefined();
  });

  it('"create_contract"는 contract executor로 라우팅된다(contractId를 반환)', async () => {
    const execution = await call("create_contract", { hospitalName: null, quoteId: "quote-1" });
    expect(execution.result.success).toBe(true);
    expect(execution.result.data?.contractId).toBe("contract-real-1");
  });

  it("계약서 원문도 Hermes로 먼저 판독하고 확인한 고객의 견적을 사용한다", async () => {
    vi.stubEnv("HERMES_BASE_URL", "https://hermes.example.test");
    vi.stubEnv("HERMES_API_SECRET", "test-only");
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ content: JSON.stringify({
      clientName: "유진스의원", titleTopic: null, isEvent: false, contactName: null, phone: null, email: null,
      blankContact: true, shootDate: null, items: [], fixedTotal: null, itemPricesHidden: false, vatIncluded: false,
      depositRate: null, discount: null, roundDownUnit: null, brandExplicit: null, unreadLines: [], uncertain: [],
    }) }));
    vi.stubGlobal("fetch", fetcher);
    const execution = await call("create_contract", { hospitalName: "다른의원" }, {
      ...baseContext, currentRequestText: "유진스의원 계약서 만들어줘",
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][0]).toBe("https://hermes.example.test/olivia/quote-reader");
    expect(execution.result).toMatchObject({
      success: true, data: { contractId: "contract-real-1", hospitalName: "유진스의원", readerEngine: "hermes" },
      verification: { persisted: true },
    });
  });

  it('"calendar_add"는 calendar executor로 라우팅된다(taskId를 반환)', async () => {
    const execution = await call("calendar_add", { date: "2026-09-01", title: "미팅", time: null, location: null, memo: null, category: null });
    expect(execution.result.success).toBe(true);
    expect(execution.result.data?.taskId).toBe("task-1");
  });

});
