import type { FunctionTool } from "openai/resources/responses/responses";
import { z } from "zod";
import { ensurePrimaryAssistantOwner } from "@/lib/assistant/owners/service";
import { mergeAssistantConversationMetadata } from "@/lib/assistant/conversations/service";
import { BRIDGE_PHOTO_TASKS, PHOTO_TASK_KEYWORDS, parseBridgePhotoTask, type BridgePhotoTask } from "@/lib/olivia/capabilities/photoTaskKeywords";
import type { OliviaContextSnapshot, OliviaToolResult, BridgePhotoMessageBlock } from "@/lib/olivia/v2/types";
import { getSupabaseAdmin } from "@/lib/supabase";
import { nextBridgePhotoFlow, prepareBridgePhotoTurn } from "./bridgePhotoFlow";
import { createVerification } from "./verification";

export const BRIDGE_PHOTO_TASK_TOOL: FunctionTool = {
  type: "function", name: "bridge_photo_task", strict: false,
  description: "명시적으로 요청받은 Olivia Bridge 사진 작업을 현재 폴더 또는 지정된 촬영 폴더에 연결합니다. 질문·취소·부정에는 실행하지 않습니다. 경로나 조건을 추측하지 마세요. 확인이 필요하면 답변에 선택지를 표시합니다.",
  parameters: {
    type: "object", additionalProperties: false, required: ["task"],
    properties: {
      task: { type: "string", enum: BRIDGE_PHOTO_TASKS },
      folder: { type: "string", description: "사용자가 말한 촬영 폴더의 이름 또는 날짜" },
      filter: {
        type: "object", additionalProperties: false, properties: {
          mode: { type: "string", enum: ["auto", "selection", "all"] },
          rating: { type: "object", additionalProperties: false, properties: {
            value: { type: "integer", minimum: 1, maximum: 5 }, atLeast: { type: "boolean" },
          }, required: ["value", "atLeast"] },
          color: { type: "string", enum: Object.keys(PHOTO_TASK_KEYWORDS.colors) },
          source: { type: "string", enum: ["olivia", "adobe", "both"] },
        },
      },
      options: {
        type: "object", additionalProperties: false, properties: {
          longEdge: { type: "integer", minimum: 1, maximum: 25_000 },
          quality: { type: "integer", minimum: 1, maximum: 100 },
          pattern: { type: "string", description: "번호 자리에 {n}을 쓰는 이름 패턴" },
          prefix: { type: "string" }, startNumber: { type: "integer", minimum: 0 }, digits: { type: "integer", minimum: 1, maximum: 5 },
          classification: { type: "string", enum: ["all", "연출", "프로필"] },
        },
      },
    },
  },
};

const inputSchema = z.strictObject({
  task: z.enum(BRIDGE_PHOTO_TASKS),
  folder: z.string().trim().min(1).max(4096).optional(),
  filter: z.strictObject({
    mode: z.enum(["auto", "selection", "all"]).default("auto"),
    rating: z.strictObject({ value: z.int().min(1).max(5), atLeast: z.boolean() }).optional(),
    color: z.enum(["red", "yellow", "green", "blue", "purple"]).optional(),
    source: z.enum(["adobe", "olivia", "both"]).optional(),
  }).default({ mode: "auto" }),
  options: z.strictObject({
    longEdge: z.int().min(1).max(25_000).optional(), quality: z.int().min(1).max(100).optional(),
    pattern: z.string().trim().min(1).max(200).optional(), prefix: z.string().trim().min(1).max(200).optional(),
    startNumber: z.int().min(0).max(99_999_999).optional(), digits: z.int().min(1).max(5).optional(),
    classification: z.enum(["all", "연출", "프로필"]).optional(),
  }).default({}),
});

export async function executeBridgePhotoTaskTool(name: string, input: Record<string, unknown>, context: OliviaContextSnapshot): Promise<OliviaToolResult> {
  const validated = inputSchema.safeParse(input);
  if (!validated.success) throw new Error("사진 작업의 조건이나 옵션을 확인해 주세요.");
  const raw = context.currentRequestText ?? "";
  const parsed = parseBridgePhotoTask(raw);
  const compact = raw.normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, "");
  const blocked = [...PHOTO_TASK_KEYWORDS.question, ...PHOTO_TASK_KEYWORDS.cancel].some((word) => compact.includes(word)) || /[?？]\s*$/u.test(raw);
  const namedByUser = !validated.data.folder || compact.toLowerCase().includes(validated.data.folder.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ""));
  if (blocked || !raw || !namedByUser || parsed && (parsed.kind !== "execute" || parsed.tasks.length !== 1 || parsed.tasks[0].task !== validated.data.task)
    || !parsed && (!context.bridgeSelection && !context.photoTool && !/사진|촬영|브릿지|jpg|raw/iu.test(raw) || !/해|줘|하자|부탁|시작|진행|실행/u.test(raw))) {
    throw new Error("실행할 사진 작업을 명확히 요청해 주세요.");
  }
  const request: BridgePhotoTask = parsed?.tasks[0] ?? validated.data;
  const db = getSupabaseAdmin();
  const turn = await prepareBridgePhotoTurn({ db, context, request: { kind: "execute", tasks: [request] }, reply: raw });
  if (!turn) throw new Error("사진 작업을 준비하지 못했습니다.");
  const needsConversation = Boolean(turn.flow);
  if (needsConversation && !context.currentConversationId) throw new Error("사진 작업은 Olivia 채팅에서 요청해 주세요.");
  const result = await turn.start?.();
  const pending = turn.start ? nextBridgePhotoFlow(turn.flow, result?.job) : turn.flow;
  if (pending && context.currentConversationId) {
    const owner = await ensurePrimaryAssistantOwner(db);
    await mergeAssistantConversationMetadata(db, {
      ownerId: owner.id, conversationId: context.currentConversationId,
      metadata: { pendingBridgePhotoTask: pending },
    });
  }
  const blocks: BridgePhotoMessageBlock[] = [];
  if (turn.choices) blocks.push({ type: "bridge_photo_choices", choices: turn.choices });
  if (result?.job) blocks.push({ type: "bridge_photo_job", job: result.job });
  return {
    tool: name, success: true,
    data: { summary: [turn.message, result?.message].filter(Boolean).join("\n"), bridgePhotoBlocks: blocks, bridgePhotoAction: result?.action },
    verification: createVerification({ executed: Boolean(turn.start), persisted: Boolean(pending) }),
  };
}
