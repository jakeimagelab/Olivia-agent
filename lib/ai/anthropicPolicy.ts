export function isAnthropicAllowed() {
  return process.env.OLIVIA_ALLOW_ANTHROPIC === "1";
}

export function getAnthropicApiKey() {
  return isAnthropicAllowed() ? process.env.ANTHROPIC_API_KEY?.trim() || undefined : undefined;
}

export const ANTHROPIC_UNAVAILABLE = "Claude 직접 호출을 사용할 수 없습니다. 설정을 확인해 주세요.";

export function requireAnthropicApiKey() {
  const key = getAnthropicApiKey();
  if (!key) throw new Error(ANTHROPIC_UNAVAILABLE);
  return key;
}
