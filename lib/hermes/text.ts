import { getHermesConfig } from "./config";
import { recordHermesCall } from "./usage";

type Failure = "HERMES_NOT_CONFIGURED" | "HERMES_UNAVAILABLE" | "TIMEOUT" | "SCHEMA_ERROR" | `API_ERROR(${number})`;

export class HermesTextError extends Error {
  constructor(public readonly code: Failure, public readonly status?: number) {
    super("Hermes 텍스트 판독에 실패했습니다.");
    this.name = "HermesTextError";
  }
}

export function isHermesTextOffline(error: unknown) {
  return error instanceof HermesTextError && (error.code === "HERMES_NOT_CONFIGURED" || error.code === "HERMES_UNAVAILABLE"
    || error.code === "TIMEOUT" || error.status !== undefined && error.status >= 500);
}

/** Existing stateless Hermes reader. It accepts text and never exposes MCP tools. */
export async function requestHermesTextCompletion(input: { instructions: string; text: string; signal?: AbortSignal }) {
  let config: ReturnType<typeof getHermesConfig>;
  try { config = getHermesConfig(); }
  catch { throw new HermesTextError("HERMES_NOT_CONFIGURED"); }
  const timeout = AbortSignal.timeout(20_000);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const body = JSON.stringify({ instructions: input.instructions, text: input.text });
  recordHermesCall(body);
  try {
    const response = await fetch(`${config.baseUrl}/olivia/quote-reader`, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
      body,
      signal, cache: "no-store", redirect: "error",
    });
    if (!response.ok) throw new HermesTextError(`API_ERROR(${response.status})`, response.status);
    const payload: unknown = await response.json();
    const content = payload && typeof payload === "object" && "content" in payload ? payload.content : null;
    if (typeof content !== "string" || !content.trim()) throw new HermesTextError("SCHEMA_ERROR");
    const model = payload && typeof payload === "object" && "model" in payload && typeof payload.model === "string"
      ? payload.model.trim().slice(0, 120) : undefined;
    return { content: content.trim(), model: model || undefined };
  } catch (error) {
    if (error instanceof HermesTextError || input.signal?.aborted) throw error;
    if (timeout.aborted || error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) throw new HermesTextError("TIMEOUT");
    if (error instanceof SyntaxError) throw new HermesTextError("SCHEMA_ERROR");
    throw new HermesTextError("HERMES_UNAVAILABLE");
  }
}

export async function requestHermesText(input: Parameters<typeof requestHermesTextCompletion>[0]) {
  return (await requestHermesTextCompletion(input)).content;
}

export function trimHermesText(text: string, instructions: string) {
  // The Mac reader accepts at most 128 KiB, including JSON escapes and UTF-8.
  const encoder = new TextEncoder();
  const size = (end: number) => encoder.encode(JSON.stringify({ instructions, text: text.slice(0, end) })).byteLength;
  let limit = text.length;
  while (limit > 0 && size(limit) > 128 * 1024) limit = Math.floor(limit * 0.85);
  return text.slice(0, limit).trim();
}

export function parseHermesJson(content: string): unknown {
  try {
    return JSON.parse(/^```(?:json)?\s*([\s\S]*?)```$/iu.exec(content)?.[1] ?? content);
  } catch {
    throw new HermesTextError("SCHEMA_ERROR");
  }
}
