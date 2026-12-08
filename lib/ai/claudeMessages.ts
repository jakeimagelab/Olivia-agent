import { ANTHROPIC_UNAVAILABLE, getAnthropicApiKey } from "./anthropicPolicy";

export function requestClaudeMessages(body: object, options?: { apiKey?: string; beta?: string; signal?: AbortSignal }) {
  const configuredKey = getAnthropicApiKey();
  if (!configuredKey) throw new Error(ANTHROPIC_UNAVAILABLE);
  const apiKey = options?.apiKey ?? configuredKey;
  return fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      ...(options?.beta ? { "anthropic-beta": options.beta } : {}),
    },
    body: JSON.stringify(body),
    signal: options?.signal,
  });
}
