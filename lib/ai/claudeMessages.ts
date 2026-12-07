export function requestClaudeMessages(body: object, options?: { apiKey?: string; beta?: string; signal?: AbortSignal }) {
  const apiKey = options?.apiKey ?? process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error("ANTHROPIC_API_KEY 미설정");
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
