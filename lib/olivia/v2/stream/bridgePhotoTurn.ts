import type { SupabaseClient } from "@supabase/supabase-js";
import { mergeAssistantConversationMetadata } from "@/lib/assistant/conversations/service";
import type { BridgePhotoRequest } from "@/lib/photo-bridge/chatPhotoTask";
import type { OliviaMessageBlock, OliviaContextSnapshot, OliviaStreamEvent } from "@/lib/olivia/v2/types";
import { nextBridgePhotoFlow, prepareBridgePhotoTurn, readBridgePhotoFlow, readRecentBridgePhotoRuns, type BridgePhotoFlow } from "@/lib/olivia/v2/toolExecutors/bridgePhotoFlow";
import { isWorkerNasDisconnected } from "@/lib/remote-jobs/workerNas";
import { NAS_DISCONNECTED_MESSAGE } from "@/lib/remote-jobs/nasRoot";
import type { VerifiedWork } from "@/lib/olivia/v2/verifiedWork";

export const bridgePhotoFlowKey = "pendingBridgePhotoTask";
const bridgePhotoRunsKey = "recentBridgePhotoRuns";

export async function handleBridgePhotoTurn({ db, ownerId, conversationId, metadata, context, request, reply, messageId, send, save, fallbackNotice, stopWithoutNas = false }: {
  db: SupabaseClient;
  ownerId: string;
  conversationId: string;
  metadata: Record<string, unknown>;
  context: OliviaContextSnapshot;
  request?: BridgePhotoRequest;
  reply: string;
  messageId: string;
  fallbackNotice?: string;
  /** 모바일: NAS가 끊겨 있으면 작업을 만들지 않고 바로 이유를 답한다. */
  stopWithoutNas?: boolean;
  send: (event: OliviaStreamEvent) => void;
  save: (message: string, metadata: Record<string, unknown>) => Promise<unknown>;
}) {
  const previous = readBridgePhotoFlow(metadata[bridgePhotoFlowKey]);
  const recentRuns = readRecentBridgePhotoRuns(metadata[bridgePhotoRunsKey]);
  if (!request && !previous && !/^사진 작업 (?:선택|이어서) /u.test(reply)) return false;
  const claim = async (flow: BridgePhotoFlow) => {
    const { data, error } = await db.from("assistant_conversations")
      .update({ metadata: { ...metadata, [bridgePhotoFlowKey]: null } })
      .eq("id", conversationId).eq("owner_id", ownerId).eq(`metadata->${bridgePhotoFlowKey}->>id`, flow.id)
      .select("id").maybeSingle();
    if (error) throw error;
    return Boolean(data);
  };
  let text = "";
  const emit = (message: string) => {
    const delta = text ? `\n${message}` : message;
    text += delta;
    send({ type: "text_delta", messageId, delta });
  };
  const blocks: OliviaMessageBlock[] = [];
  let verifiedWork: VerifiedWork | undefined;
  try {
    if (stopWithoutNas && (!request || request.kind === "execute" || request.kind === "confirm")
      && await isWorkerNasDisconnected(db)) throw new Error(NAS_DISCONNECTED_MESSAGE);
    const turn = await prepareBridgePhotoTurn({ db, context, request, previous, reply, claim, recentRuns });
    if (!turn) return false;
    const result = await turn.start?.();
    if (result?.job && result.job.kind !== "local") {
      const { id, label } = result.job;
      const task = result.job.task === "jpg-prep" ? "jpg-prep" as const : "classification" as const;
      verifiedWork = { kind: "record", summary: result.message ?? `${label} 작업을 등록했어요.`,
        ...(result.job.kind === "project" && !result.finished ? { photoJob: { id, task, label } } : {}) };
    }
    const pending = turn.start ? nextBridgePhotoFlow(turn.flow, result?.job)
      : turn.flow ?? (request?.kind === "question" || request?.kind === "invalid" ? previous : undefined);
    if (!turn.retainPrevious && (pending || previous)) await mergeAssistantConversationMetadata(db, {
      ownerId, conversationId, metadata: {
        [bridgePhotoFlowKey]: pending ?? null,
        ...(turn.repeatKey && result?.job && pending ? {
          [bridgePhotoRunsKey]: [
            { key: turn.repeatKey, job: result.job, expiresAt: pending.expiresAt },
            ...recentRuns.filter((entry) => entry.key !== turn.repeatKey),
          ].slice(0, 12),
        } : {}),
      },
    });
    if (result?.action) send({ type: "ui_action", action: result.action });
    emit(turn.message);
    if (result?.message) emit(result.message);
    if (turn.choices) blocks.push({ type: "bridge_photo_choices", choices: turn.choices });
    if (result?.job) blocks.push({ type: "bridge_photo_job", job: result.job });
    for (const block of blocks) {
      if (block.type === "bridge_photo_choices" || block.type === "bridge_photo_job") send({ type: "bridge_photo_block", messageId, block });
    }
  } catch (error) {
    console.error("[bridge-photo] task failed", error);
    emit(error instanceof Error ? error.message : "사진 작업을 준비하지 못했습니다. 폴더와 연결을 확인해 주세요.");
  }
  if (fallbackNotice && !verifiedWork) emit(fallbackNotice);
  await save(text, { blocks: [{ type: "text", text }, ...blocks], routeDecision: "BRIDGE_PHOTO_TASK",
    ...(verifiedWork ? { verifiedWork: [verifiedWork] } : {}),
  });
  return true;
}
