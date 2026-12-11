"use client";

import { useCallback, useMemo, type Dispatch, type SetStateAction } from "react";

import type { OliviaBridgeSceneState } from "@/components/olivia-bridge/OliviaBridgeSceneReviewContent";
import type { BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import {
  createBridgeClassificationPlan,
  type BridgeClassificationPlan,
} from "@/lib/photo-bridge/classificationPlan";
import {
  manualPhotoDepartmentResolution,
  type PhotoDepartmentResolution,
} from "@/lib/photo-classifier/departmentResolver";

export function resolveBridgeScenePlanDisabledReason(input: {
  photoCount: number;
  sceneState: OliviaBridgeSceneState;
  sceneAnalysisReady: boolean;
  departmentLoading: boolean;
}) {
  if (input.photoCount === 0) return "현재 폴더에 분류할 JPG가 없습니다.";
  if (input.sceneState.status === "running") {
    return `${input.sceneState.stage} · ${input.sceneState.completed.toLocaleString("ko-KR")}/${input.sceneState.total.toLocaleString("ko-KR")}`;
  }
  if (input.sceneState.status === "error") {
    return input.sceneState.error ?? "Scene 분석에 실패했습니다. 다시 시도해 주세요.";
  }
  if (!input.sceneAnalysisReady) return "폴더 전체 JPG의 Scene 계획을 준비하고 있습니다.";
  if (input.departmentLoading) return "진료과 정보를 확인하고 있습니다.";
  return null;
}

export function useOliviaBridgeSceneReviewModel({
  jpgs,
  sceneReviewOpen,
  sceneState,
  photoDepartmentResolution,
  departmentLoading,
  hasActiveFolder,
  activeFolder,
  folderPath,
  folderPathSegments,
  stageBridgeClassificationPlan,
  setSceneReviewOpen,
  openClassificationPlan,
  reportScenePlanError,
}: {
  jpgs: readonly BridgeJpgFile[];
  sceneReviewOpen: boolean;
  sceneState: OliviaBridgeSceneState;
  photoDepartmentResolution: PhotoDepartmentResolution;
  departmentLoading: boolean;
  hasActiveFolder: boolean;
  activeFolder: FileSystemDirectoryHandle | null;
  folderPath: string;
  folderPathSegments: readonly string[];
  stageBridgeClassificationPlan: (plan: BridgeClassificationPlan) => void;
  setSceneReviewOpen: Dispatch<SetStateAction<boolean>>;
  openClassificationPlan: () => void;
  reportScenePlanError: (error: unknown) => void;
}) {
  const sceneAnalysis = useMemo(() => {
    const analysis = sceneState.analysis;
    if (!sceneReviewOpen || sceneState.status !== "complete" || !analysis || analysis.files.length !== jpgs.length) return null;
    const analyzedById = new Map(analysis.files.map((file) => [file.id, file]));
    return jpgs.every((photo) => {
      const analyzed = analyzedById.get(photo.id);
      return analyzed?.size === photo.size && analyzed.lastModified === photo.lastModified;
    }) ? analysis : null;
  }, [jpgs, sceneReviewOpen, sceneState.analysis, sceneState.status]);
  const scenePhotoByName = useMemo(() => new Map((sceneAnalysis?.files ?? jpgs)
    .map((photo) => [photo.classificationName ?? photo.name, photo])), [jpgs, sceneAnalysis]);
  const scenes = sceneAnalysis?.scenes ?? [];
  const sceneBoundaryReviewCount = scenes.filter((scene) => scene.needsReview).length;
  const scenePlanDisabledReason = resolveBridgeScenePlanDisabledReason({
    photoCount: jpgs.length,
    sceneState,
    sceneAnalysisReady: scenes.length > 0,
    departmentLoading,
  });

  const applyScenePlan = useCallback(() => {
    if (!hasActiveFolder || !sceneAnalysis || scenePlanDisabledReason !== null) return;
    try {
      if (activeFolder) {
        stageBridgeClassificationPlan(createBridgeClassificationPlan({
          folderKey: folderPath,
          folderName: activeFolder.name,
          folderPath: folderPathSegments,
          directory: activeFolder,
          analysis: sceneAnalysis,
          departmentResolution: photoDepartmentResolution.status === "resolved"
            ? photoDepartmentResolution
            : manualPhotoDepartmentResolution("general"),
        }));
      }
      setSceneReviewOpen(false);
      openClassificationPlan();
    } catch (error) {
      reportScenePlanError(error);
    }
  }, [activeFolder, folderPath, folderPathSegments, hasActiveFolder, openClassificationPlan,
    photoDepartmentResolution, reportScenePlanError, sceneAnalysis, scenePlanDisabledReason, setSceneReviewOpen, stageBridgeClassificationPlan]);

  return { scenePhotoByName, scenes, sceneBoundaryReviewCount, scenePlanDisabledReason, applyScenePlan };
}
