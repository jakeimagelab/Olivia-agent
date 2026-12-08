import type { SceneType } from "./types";

export function scenesForRequestedOnly<Scene extends { sceneType: SceneType | null }>(
  scenes: Scene[], only?: "all" | "연출" | "프로필" | "인테리어",
): Scene[] {
  if (!only || only === "all") return scenes;
  return scenes.filter(({ sceneType }) => {
    if (only === "프로필") return sceneType === "profile";
    if (only === "인테리어") return sceneType === "interior";
    return sceneType === "consultation" || sceneType === "treatment" || sceneType === "skin_care";
  });
}
