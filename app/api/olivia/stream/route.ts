import { NextRequest } from "next/server";
import { processOliviaRequest, readLegacyOliviaReply } from "@/lib/assistant/core/legacyOliviaCore";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function sseEvent(event: string, data: unknown) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

// 기존 채팅 클라이언트의 SSE 응답 형식을 유지한다.
export async function POST(req: NextRequest) {
  const body = await req.json();

  // 도구 실행(pendingTool)은 LLM 생성이 없어 스트리밍 이점이 없다 — 기존 비스트리밍 경로를
  // 그대로 위임해서 로직을 중복하지 않는다.
  if (body.pendingTool) {
    return processOliviaRequest(body, req);
  }

  const encoder = new TextEncoder();
  const abort = new AbortController();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        try {
          controller.enqueue(encoder.encode(sseEvent(event, data)));
        } catch {
          // 클라이언트가 이미 연결을 끊은 뒤 enqueue 시도 — 무시
        }
      };

      try {
        const reply = await readLegacyOliviaReply(body, AbortSignal.any([req.signal, abort.signal]));
        if (reply.text) send("text_delta", { delta: reply.text });
        send("done", reply);
      } catch (e: any) {
        if (e?.name !== "APIUserAbortError") {
          send("error", { error: e?.message ?? "스트리밍 중 오류가 발생했어요." });
        }
      } finally {
        controller.close();
      }
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
