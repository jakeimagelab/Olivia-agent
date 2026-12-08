import { requestHermesText } from "@/lib/hermes/text";
import { getAnthropicApiKey } from "./anthropicPolicy";
import { requestClaudeMessages } from "./claudeMessages";

type TextMessages = {
  model: string;
  max_tokens: number;
  system?: string;
  messages: { role: "user" | "assistant"; content: string }[];
};

/** Text-only callers share the existing messages response shape with their opt-in Claude path. */
export async function requestOliviaTextMessages(body: TextMessages, options?: { signal?: AbortSignal }) {
  if (getAnthropicApiKey()) return requestClaudeMessages(body, options);
  const instructions = [
    body.system,
    `요청한 응답 형식을 따르고 결과는 ${Math.min(body.max_tokens, 4000)} 토큰 이내로 작성하세요.`,
  ].filter(Boolean).join("\n\n");
  const text = body.messages.length === 1 ? body.messages[0].content : JSON.stringify(body.messages);
  const content = await requestHermesText({ instructions, text, signal: options?.signal });
  return Response.json({ content: [{ type: "text", text: content }], model: "hermes-codex" });
}
