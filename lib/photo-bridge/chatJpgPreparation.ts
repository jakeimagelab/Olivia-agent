const STORAGE_KEY = "olivia-bridge:chat-jpg-prep";
const TTL_MS = 2 * 60_000;

function chatJpgTarget(route: URL) {
  if (route.pathname !== "/photo-tools/jpg-prep" || route.searchParams.get("whole") !== "1"
    || route.searchParams.has("local") || route.searchParams.has("handoff")) return null;
  const folder = route.searchParams.get("folder");
  const id = route.searchParams.get("selection");
  const request = route.searchParams.get("run");
  if (!folder?.startsWith("local:") || !id || !request) return null;
  return JSON.stringify([folder, id, request]);
}

// A link can open the tool, but only this one-shot chat action can start a file operation.
export function authorizeChatJpgPreparation(href: string) {
  if (!href.startsWith("/photo-tools/jpg-prep?")) return;
  try {
    const target = chatJpgTarget(new URL(href, "https://olivia.local"));
    if (target) sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ target, expires: Date.now() + TTL_MS }));
  } catch {
    // The tool still opens for manual operation when storage is unavailable.
  }
}

export function takeChatJpgPreparation(route: URL): boolean {
  const target = chatJpgTarget(route);
  if (!target) return false;
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null") as { target: string; expires: number } | null;
    if (!saved || target !== saved.target) return false;
    sessionStorage.removeItem(STORAGE_KEY);
    return saved.expires >= Date.now();
  } catch {
    return false;
  }
}
