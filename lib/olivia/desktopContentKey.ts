import type { WindowContext } from "@/lib/store/useOliviaDesktopStore";

export function getDesktopContentKey(input: {
  windowId: string;
  appId: string;
  context?: WindowContext;
}): string {
  // 브릿지는 폴더를 옮길 때마다 resourceId(현재 폴더 경로)가 바뀐다. 이 값을 key에 넣으면
  // 폴더 이동마다 브릿지 전체가 다시 만들어지고(깜빡임), 마지막 저장 폴더로 복원된다(리셋).
  if (input.appId === "conti" || input.appId === "customer" || input.appId === "quote" || input.appId === "olivia-bridge") return input.windowId;
  if (input.windowId.startsWith("photo-tool:")) return input.windowId;
  return `${input.appId}:${input.context?.resourceId ?? ""}:${input.context?.clientId ?? ""}:${input.context?.projectId ?? ""}`;
}
