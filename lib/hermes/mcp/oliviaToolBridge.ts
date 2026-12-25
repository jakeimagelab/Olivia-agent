import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { OLIVIA_V2_TOOLS, executeAgentTool } from "@/lib/olivia/v2/toolExecutor";
import type { OliviaContextSnapshot } from "@/lib/olivia/v2/types";
import { assertToolResultVerified } from "@/lib/olivia/v2/toolExecutors/verification";
import { normalizeToolError } from "@/lib/olivia/v2/toolError";
import { getHermesExecutionContext } from "@/lib/hermes/executionContext";
import { recordHermesToolCall, recordHermesVerifiedWork } from "@/lib/hermes/toolAudit";
import { recordHermesMcpListTools } from "@/lib/system-status/mcpSignal";
import { getHermesToolMode, getHermesToolPolicy } from "./exposurePolicy";

type JsonSchema = Record<string, unknown>;
const validator = new AjvJsonSchemaValidator();

const HERMES_TOOL_ALIASES: Record<string, string> = {};

const HERMES_TOOL_OVERRIDES: Record<string, { description: string; parameters: JsonSchema }> = {
  get_project_snapshot: {
    description: "Read the canonical Olivia Core project snapshot for an exact workflow run. Never infer workflow/resource state from chat history when this tool is available.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        workflowRunId: { type: "string", format: "uuid" },
      },
      required: ["workflowRunId"],
    },
  },
};

function exposedHermesToolName(executorToolName: string) {
  return Object.entries(HERMES_TOOL_ALIASES).find(([, executor]) => executor === executorToolName)?.[0] ?? executorToolName;
}

function executorToolName(exposedToolName: string) {
  return HERMES_TOOL_ALIASES[exposedToolName] ?? exposedToolName;
}

function hermesToolShape(executorName: string, description: string | null | undefined, parameters: unknown) {
  const exposedName = exposedHermesToolName(executorName);
  const override = HERMES_TOOL_OVERRIDES[exposedName];
  return {
    exposedName,
    description: override?.description ?? description ?? undefined,
    parameters: override?.parameters ?? parameters,
  };
}

// 모든 도구에 붙는 값이라 설명을 도구마다 되풀이하지 않는다. 쓰는 법은 시스템 안내문에 한 번 적혀 있다.
function schemaWithRequestId(parameters: unknown): JsonSchema {
  const schema = parameters && typeof parameters === "object" && !Array.isArray(parameters) ? parameters as JsonSchema : { type: "object" };
  const properties = schema.properties && typeof schema.properties === "object" && !Array.isArray(schema.properties) ? schema.properties as Record<string, unknown> : {};
  return { ...schema, properties: { ...properties, requestId: { type: "string", format: "uuid" } } };
}

// Hermes는 MCP ListTools 결과를 연결 단위로 캐시한다. 따라서 request별로 다른 목록을 주면
// 먼저 캐시한 turn의 도구만 계속 보이게 된다. Hermes 경로는 항상 하나의 안정적인 전체 catalog를
// 제공한다. selectOliviaTools()는 레거시 OpenAI Responses 경로에서만 사용한다.
export function listHermesOliviaTools(requestId?: string) {
  // 호출 호환성을 위해 requestId는 받되, catalog 결정에는 절대 쓰지 않는다.
  void requestId;
  const allowed = OLIVIA_V2_TOOLS.filter((tool) => getHermesToolPolicy(tool.name) !== "blocked");
  return allowed.map((tool) => {
    const shape = hermesToolShape(tool.name, tool.description, tool.parameters);
    return {
      name: shape.exposedName,
      description: shape.description,
      inputSchema: schemaWithRequestId(shape.parameters),
      annotations: getHermesToolPolicy(tool.name) === "approval" ? { destructiveHint: true, openWorldHint: false } : { openWorldHint: false },
    };
  });
}

function inferResource(data: Record<string, unknown> | undefined, toolName: string) {
  const resourceId = data && [data.resourceId, data.quoteId, data.contractId, data.contiId, data.memoId, data.taskId, data.clientId].find((value): value is string => typeof value === "string" && Boolean(value));
  const resourceType = typeof data?.resourceType === "string" ? data.resourceType : toolName.includes("quote") ? "quote" : toolName.includes("contract") ? "contract" : toolName.includes("conti") ? "conti" : toolName.includes("memo") ? "memo" : toolName.includes("calendar") ? "calendar" : toolName.includes("work") ? "work" : toolName.includes("client") ? "client" : undefined;
  return { resourceType, resourceId };
}

export async function executeHermesOliviaTool(options: { toolName: string; input?: Record<string, unknown>; requestId?: string; fallbackContext?: OliviaContextSnapshot }) {
  const executorName = executorToolName(options.toolName);
  const definition = OLIVIA_V2_TOOLS.find((tool) => tool.name === executorName);
  if (!definition || getHermesToolPolicy(executorName) === "blocked") {
    return { isError: true as const, content: [{ type: "text" as const, text: JSON.stringify({ success: false, code: "TOOL_NOT_AVAILABLE", error: "이 Olivia 작업은 현재 MCP에서 실행할 수 없습니다." }) }] };
  }
  const input = { ...(options.input ?? {}) };
  const requestId = options.requestId || (typeof input.requestId === "string" ? input.requestId : undefined);
  delete input.requestId;
  const mode = getHermesToolMode(definition.name, definition.description ?? "");
  const checked = validator.getValidator(
    hermesToolShape(definition.name, definition.description, definition.parameters).parameters as JsonSchema,
  )(input);
  if (!checked.valid) {
    const error = checked.errorMessage || "Tool 입력값이 schema와 일치하지 않습니다.";
    recordHermesToolCall(requestId, options.toolName, { success: false, mode, error, code: "INVALID_TOOL_INPUT", uiToolName: executorName });
    return { isError: true as const, content: [{ type: "text" as const, text: JSON.stringify({ success: false, code: "INVALID_TOOL_INPUT", error }) }] };
  }
  const context = getHermesExecutionContext(requestId)?.context ?? options.fallbackContext ?? { recentActions: [], revision: 0 };
  if (mode === "mutation" && context.canEdit === false) {
    const error = "현재 Olivia Context에는 수정 권한이 없습니다.";
    recordHermesToolCall(requestId, options.toolName, { success: false, mode, error, code: "PERMISSION_DENIED", uiToolName: executorName });
    return { isError: true as const, content: [{ type: "text" as const, text: JSON.stringify({ success: false, code: "PERMISSION_DENIED", error }) }] };
  }
  try {
    const { result, uiActions } = await executeAgentTool({ id: crypto.randomUUID(), name: executorName, arguments: JSON.stringify(input) }, context);
    const resource = inferResource(result.data, executorName);
    const changedEntityId = typeof result.data?.changedEntityId === "string" ? result.data.changedEntityId : undefined;
    if (!result.success) {
      const failure = { success: false as const, error: result.error || "요청을 처리하지 못했어요.", code: result.code || "TOOL_EXECUTION_FAILED", details: result.details, data: result.data, verification: result.verification, uiActions };
      recordHermesToolCall(requestId, options.toolName, { ...failure, mode, uiToolName: executorName, ...resource, changedEntityId });
      if (mode === "mutation") await recordHermesVerifiedWork(requestId, result);
      return { isError: true as const, content: [{ type: "text" as const, text: JSON.stringify(failure) }] };
    }
    assertToolResultVerified(result, mode);
    const data = resource.resourceType || resource.resourceId ? { ...(result.data ?? {}), ...resource } : result.data;
    const success = { success: true as const, data, verification: result.verification, uiActions };
    recordHermesToolCall(requestId, options.toolName, { ...success, mode, uiToolName: executorName, ...resource, changedEntityId });
    if (mode === "mutation") await recordHermesVerifiedWork(requestId, result);
    return { content: [{ type: "text" as const, text: JSON.stringify(success) }], structuredContent: success as unknown as Record<string, unknown> };
  } catch (error) {
    const failure = { success: false as const, ...normalizeToolError(error) };
    const resource = inferResource(input, definition.name);
    recordHermesToolCall(requestId, options.toolName, { ...failure, mode, uiToolName: executorName, ...resource });
    return { isError: true as const, content: [{ type: "text" as const, text: JSON.stringify(failure) }] };
  }
}

function requestIdFromHeaders(extra: { requestInfo?: { headers?: Record<string, string | string[] | undefined> } }): string | undefined {
  const header = extra.requestInfo?.headers?.["x-olivia-request-id"];
  return Array.isArray(header) ? header[0] : header;
}

export function attachOliviaToolBridge(server: Server) {
  server.setRequestHandler(ListToolsRequestSchema, async (_request, extra) => {
    const requestId = requestIdFromHeaders(extra);
    const executionContext = getHermesExecutionContext(requestId);
    const tools = listHermesOliviaTools();
    // 실제 Hermes reverse-MCP ListTools 응답을 requestId와 함께 남긴다. 도구 이름은 공개된
    // capability 이름일 뿐이며, 사용자 메시지·경로·secret은 기록하지 않는다.
    console.info("[HermesMcpListTools]", {
      requestId: requestId ?? null,
      hasExecutionContext: Boolean(executionContext),
      catalogMode: "full",
      returnedToolCount: tools.length,
      returnedToolNames: tools.map((tool) => tool.name),
      includesPhotoStorageTools: {
        findPhotoFolder: tools.some((tool) => tool.name === "find_photo_folder"),
        startPhotoSourcePrep: tools.some((tool) => tool.name === "start_photo_source_prep"),
        startPhotoSceneSort: tools.some((tool) => tool.name === "start_photo_scene_sort"),
      },
    });
    // 이 기록은 연결 진단용일 뿐이다. 실패해도 recordHermesMcpListTools 내부에서 삼키므로
    // Hermes의 실제 ListTools 응답은 항상 계속된다.
    await recordHermesMcpListTools(tools.length);
    return { tools };
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    return executeHermesOliviaTool({
      toolName: request.params.name,
      input: request.params.arguments,
      requestId: requestIdFromHeaders(extra),
    });
  });
}
