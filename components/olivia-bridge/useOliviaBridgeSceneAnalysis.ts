"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { OliviaBridgeSceneState } from "@/components/olivia-bridge/OliviaBridgeSceneReviewContent";
import { analyzeBridgeScenes, type BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import { loadRemoteBridgeSceneJpgs } from "@/lib/photo-bridge/remoteThumbnails";
import { fetchPhotoDepartmentContext } from "@/lib/photo-classifier/departmentContextClient";
import {
  manualPhotoDepartmentResolution,
  type PhotoDepartmentResolution,
} from "@/lib/photo-classifier/departmentResolver";
import type { MedicalDepartment } from "@/lib/photo-classifier/types";
import { folderFingerprint } from "@/lib/photo-classifier/scene-cache";

const EMPTY_SCENE_STATE: OliviaBridgeSceneState = {
  status: "idle",
  stage: "폴더를 선택해 주세요",
  completed: 0,
  total: 0,
  scenes: [],
  analysis: null,
};

const SCENE_ANALYSIS_CACHE_LIMIT = 5;
const sceneAnalysisCache = new Map<string, NonNullable<OliviaBridgeSceneState["analysis"]>>();

function rememberSceneAnalysis(key: string, analysis: NonNullable<OliviaBridgeSceneState["analysis"]>) {
  sceneAnalysisCache.delete(key);
  sceneAnalysisCache.set(key, analysis);
  while (sceneAnalysisCache.size > SCENE_ANALYSIS_CACHE_LIMIT) {
    const oldestKey = sceneAnalysisCache.keys().next().value;
    if (typeof oldestKey !== "string") break;
    sceneAnalysisCache.delete(oldestKey);
  }
}

export function useOliviaBridgeSceneAnalysis({
  enabled,
  hasActiveFolder,
  scanStatus,
  jpgs,
  remotePath,
  folderPath,
  folderPathSegments,
  clientId,
  workflowRunId,
  setDepartmentResolution,
}: {
  enabled: boolean;
  hasActiveFolder: boolean;
  scanStatus: "idle" | "restoring" | "loading" | "ready" | "error";
  jpgs: readonly BridgeJpgFile[];
  remotePath?: string;
  folderPath: string;
  folderPathSegments: readonly string[];
  clientId?: string;
  workflowRunId?: string;
  setDepartmentResolution: (resolution: PhotoDepartmentResolution) => void;
}) {
  const [sceneState, setSceneState] = useState<OliviaBridgeSceneState>(EMPTY_SCENE_STATE);
  const [sceneRunKey, setSceneRunKey] = useState(0);
  const [departmentLoading, setDepartmentLoading] = useState(false);
  const [departmentError, setDepartmentError] = useState("");
  const [departmentPickerOpen, setDepartmentPickerOpen] = useState(false);
  const closeDepartmentPicker = useCallback(() => setDepartmentPickerOpen(false), []);
  const jpgsRef = useRef(jpgs);
  const runningKey = useRef<string | null>(null);
  jpgsRef.current = jpgs;
  const folderContextKey = hasActiveFolder && scanStatus === "ready" ? folderPath : "";
  const analysisKey = useMemo(() => folderFingerprint(folderPath, jpgs.map((photo) => ({
    name: photo.id,
    size: photo.size,
    lastModified: photo.lastModified,
  }))), [folderPath, jpgs]);
  const shouldAnalyze = enabled || runningKey.current === analysisKey;

  useEffect(() => {
    if (!folderContextKey) {
      setSceneState(EMPTY_SCENE_STATE);
      return;
    }
    setSceneState({
      status: "idle",
      stage: "사진 분류를 열면 폴더 전체 JPG를 분석합니다",
      completed: 0,
      total: 0,
      scenes: [],
      analysis: null,
    });
  }, [folderContextKey]);

  useEffect(() => {
    if (shouldAnalyze) return;
    setSceneState((previous) => previous.status === "running" ? {
      status: "idle",
      stage: "사진 분류를 열면 폴더 전체 JPG를 분석합니다",
      completed: 0,
      total: 0,
      scenes: [],
      analysis: null,
    } : previous);
  }, [shouldAnalyze]);

  useEffect(() => {
    if (!shouldAnalyze || !hasActiveFolder || scanStatus !== "ready") return;
    const targetJpgs = jpgsRef.current;
    if (!targetJpgs.length) {
      setSceneState({ status: "idle", stage: "현재 폴더에 분류할 JPG가 없습니다.", completed: 0, total: 0, scenes: [], analysis: null });
      return;
    }
    const cachedAnalysis = sceneAnalysisCache.get(analysisKey);
    if (cachedAnalysis) {
      setSceneState({
        status: "complete",
        stage: "Scene 분류 계획 준비됨",
        completed: cachedAnalysis.files.length,
        total: cachedAnalysis.files.length,
        scenes: cachedAnalysis.scenes,
        analysis: cachedAnalysis,
      });
      return;
    }
    const controller = new AbortController();
    runningKey.current = analysisKey;
    let lastProgressAt = 0;
    let lastProgressStage = "";
    setSceneState({ status: "running", stage: "AI Scene 사전 분석 준비", completed: 0, total: targetJpgs.length, scenes: [], analysis: null });
    const onProgress = (completed: number, total: number, stage: string) => {
      if (controller.signal.aborted) return;
      const now = performance.now();
      if (stage === lastProgressStage && completed < total && now - lastProgressAt < 120) return;
      lastProgressAt = now;
      lastProgressStage = stage;
      setSceneState((previous) => ({ ...previous, status: "running", completed, total, stage }));
    };
    const loadJpgs = remotePath
      ? loadRemoteBridgeSceneJpgs(remotePath, targetJpgs, controller.signal,
          (completed, total) => onProgress(completed, total, "NAS 사진 불러오는 중"))
      : Promise.resolve(targetJpgs);
    void loadJpgs.then((readyJpgs) => analyzeBridgeScenes({
      folderKey: folderPath, jpgs: readyJpgs, signal: controller.signal, onProgress,
    })).then((analysis) => {
      if (controller.signal.aborted) return;
      runningKey.current = null;
      const representatives = new Set(analysis.scenes.map((scene) => scene.representativeFileName));
      const review = remotePath ? {
        ...analysis,
        files: analysis.files.map((file) => representatives.has(file.name) ? file : { ...file, thumbnailUrl: undefined }),
      } : analysis;
      rememberSceneAnalysis(analysisKey, review);
      setSceneState({ status: "complete", stage: "Scene 분류 계획 준비됨", completed: targetJpgs.length, total: targetJpgs.length, scenes: review.scenes, analysis: review });
    })
      .catch((error) => {
        if (controller.signal.aborted) return;
        runningKey.current = null;
        setSceneState({ status: "error", stage: "Scene 분석 오류", completed: 0, total: targetJpgs.length, scenes: [], analysis: null, error: error instanceof Error ? error.message : "Scene 분석에 실패했습니다." });
      });
    return () => {
      controller.abort();
      if (runningKey.current === analysisKey) runningKey.current = null;
    };
  }, [analysisKey, shouldAnalyze, folderPath, hasActiveFolder, remotePath, scanStatus, sceneRunKey]);

  useEffect(() => {
    if (!hasActiveFolder || !folderPathSegments.length || scanStatus !== "ready") return;
    const controller = new AbortController();
    setDepartmentLoading(true);
    setDepartmentError("");
    setDepartmentPickerOpen(false);
    void fetchPhotoDepartmentContext({ clientId, workflowRunId, folderPath: folderPathSegments }, { signal: controller.signal })
      .then((resolution) => {
        setDepartmentResolution(resolution);
        setDepartmentPickerOpen(false);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setDepartmentResolution({ status: "unknown", evidence: [] });
        setDepartmentPickerOpen(false);
        setDepartmentError(error instanceof Error ? error.message : "진료과 정보를 확인하지 못했습니다.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setDepartmentLoading(false);
      });
    return () => controller.abort();
  }, [clientId, folderPathSegments, hasActiveFolder, scanStatus, setDepartmentResolution, workflowRunId]);

  const chooseDepartment = useCallback((department: MedicalDepartment) => {
    setDepartmentResolution(manualPhotoDepartmentResolution(department));
    setDepartmentError("");
    setDepartmentPickerOpen(false);
  }, [setDepartmentResolution]);
  const retrySceneAnalysis = useCallback(() => setSceneRunKey((value) => value + 1), []);
  const openDepartmentPicker = useCallback(() => setDepartmentPickerOpen(true), []);
  const reportScenePlanError = useCallback((error: unknown) => {
    setSceneState((previous) => ({
      ...previous,
      status: "error",
      stage: "Scene 계획 적용 오류",
      error: error instanceof Error ? error.message : "Scene 계획을 적용하지 못했습니다.",
    }));
  }, []);

  return {
    sceneState,
    departmentLoading,
    departmentError,
    departmentPickerOpen,
    chooseDepartment,
    retrySceneAnalysis,
    openDepartmentPicker,
    closeDepartmentPicker,
    reportScenePlanError,
  };
}
