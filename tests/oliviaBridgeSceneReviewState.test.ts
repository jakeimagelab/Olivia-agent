import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { resolveBridgeScenePlanDisabledReason } from "@/components/olivia-bridge/useOliviaBridgeSceneReviewModel";
import type { OliviaBridgeSceneState } from "@/components/olivia-bridge/OliviaBridgeSceneReviewContent";

const COMPLETE_STATE: OliviaBridgeSceneState = {
  status: "complete",
  stage: "Scene 분류 계획 준비됨",
  completed: 12,
  total: 12,
  scenes: [],
  analysis: null,
};

describe("Olivia Bridge Scene 검토 상태", () => {
  it("버튼이 꺼진 정확한 이유를 우선순위대로 알려준다", () => {
    const base = {
      photoCount: 12,
      sceneState: COMPLETE_STATE,
      sceneAnalysisReady: true,
      departmentLoading: false,
    };

    expect(resolveBridgeScenePlanDisabledReason({ ...base, photoCount: 0 })).toContain("분류할 JPG가 없습니다");
    expect(resolveBridgeScenePlanDisabledReason({ ...base, sceneAnalysisReady: false })).toContain("폴더 전체 JPG");
    expect(resolveBridgeScenePlanDisabledReason({
      ...base,
      sceneState: { ...COMPLETE_STATE, status: "running", stage: "화면 특징 분석 중", completed: 5 },
      sceneAnalysisReady: false,
    })).toBe("화면 특징 분석 중 · 5/12");
    expect(resolveBridgeScenePlanDisabledReason({ ...base, departmentLoading: true })).toContain("진료과 정보");
    expect(resolveBridgeScenePlanDisabledReason(base)).toBeNull();
  });

  it("Scene 창을 열면 폴더 전체를 분석하고 같은 전체 범위로 계획을 적용한다", () => {
    const workspace = readFileSync("components/olivia-bridge/OliviaBridgeWorkspace.tsx", "utf8");
    const analysisHook = readFileSync("components/olivia-bridge/useOliviaBridgeSceneAnalysis.ts", "utf8");
    const reviewModel = readFileSync("components/olivia-bridge/useOliviaBridgeSceneReviewModel.ts", "utf8");
    const sceneCache = readFileSync("lib/photo-classifier/scene-cache.ts", "utf8");
    const bridgeFiles = readFileSync("lib/photo-bridge/bridgeFiles.ts", "utf8");

    expect(workspace).toMatch(/useOliviaBridgeSceneAnalysis\(\{[\s\S]*?enabled: sceneReviewOpen,[\s\S]*?jpgs: scan\.jpgs,/);
    expect(workspace).toContain("onRun={openTool}");
    expect(workspace).toContain('openStandalone("classification", true, id)');
    expect(workspace).toContain('const row = tool === "classification" ? null : await saveSelectionNow()');
    expect(reviewModel).not.toContain("selectedIds");
    expect(reviewModel).toContain("analysis.files.length !== jpgs.length");
    expect(analysisHook).toContain("const shouldAnalyze = enabled || runningKey.current === analysisKey");
    expect(analysisHook).toContain("if (!shouldAnalyze || !hasActiveFolder || scanStatus !== \"ready\") return");
    expect(sceneCache).toContain("export async function getCachedFeatures");
    expect(sceneCache).toContain("export async function setCachedFeatures");
    expect(bridgeFiles).toContain("const cached = await getCachedFeatures(cacheKeys)");
    expect(bridgeFiles).toContain("await setCachedFeatures(cacheEntries)");
  });

  it("일반 Bridge 계획은 이전 실행 모드와 무관하게 적용하고 NAS 연결 폴더는 워커로 보낸다", () => {
    const workspace = readFileSync("components/photo-classifier/PhotoSortingWorkspace.tsx", "utf8");

    expect(workspace).toContain("enabled: isEmbedded && !linkedNasSource,");
    expect(workspace).toContain('const executionMode = linkedNasSource ? "REMOTE_WORKER" : studioExecutionMode;');
    expect(workspace).toContain("linkedPhotoPaths: linkedNasSource?.photoPaths,");
    expect(workspace).not.toContain("enabled: isEmbedded && executionMode === \"LOCAL_DIRECT\"");
  });
});
