import type { BridgeClassificationPlan } from "@/lib/photo-bridge/classificationPlan";
import { rememberBridgeToolHandoff, takeBridgeToolHandoff } from "@/lib/photo-bridge/recentFolder";

export async function stageStandaloneBridgePlan(plan: BridgeClassificationPlan) {
  const id = crypto.randomUUID();
  await rememberBridgeToolHandoff(id, plan);
  return id;
}

export function takeStandaloneBridgePlan(id: string) {
  return takeBridgeToolHandoff<BridgeClassificationPlan>(id);
}
