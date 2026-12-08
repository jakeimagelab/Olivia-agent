"use client";

import { listStandaloneLocalJpgs } from "@/lib/photo-bridge/standalonePhotoSources";
import { reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import { scenesForRequestedOnly } from "@/lib/photo-classifier/photoSceneScope";
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from "react";

import { runBrowserFieldClassification } from "@/lib/photo-classifier/browserFieldClassificationRunner";
import type { SplitRawFile } from "@/lib/photo-classifier/browserFileOps";
import { runBrowserFieldReviewConfirmation } from "@/lib/photo-classifier/browserFieldReviewRunner";
import type {
  AccuracyReport,
  ClassificationJobState,
  SceneBoundaryDecision,
  SceneCorrection,
} from "@/lib/photo-classifier/hybrid-types";
import type { SceneWeightProfile } from "@/lib/photo-classifier/pattern-analysis";
import type { MergeDecision, SceneMergeCandidate } from "@/lib/photo-classifier/scene-merge-types";
import { DEPARTMENT_DISPLAY, type FieldScene, type FieldStats, type MedicalDepartment } from "@/lib/photo-classifier/types";
import { useBackgroundJobsStore } from "@/lib/store/useBackgroundJobsStore";
import { useOliviaConversationStore } from "@/lib/store/useOliviaConversationStore";
import type { PhotoClassificationProgress } from "./usePhotoClassificationProgress";

export const PHOTO_CLASSIFY_JOB_ID = "photo-classify";

type StateSetter<T> = Dispatch<SetStateAction<T>>;

type FieldClassificationSettings = {
  department: MedicalDepartment;
  gapMinutes: number;
  fastAnalyzeMode: boolean;
  aiNamingEnabled: boolean;
  departmentLogicEnabled: boolean;
  qualityAnalysisEnabled: boolean;
  profileClassificationEnabled: boolean;
  rawSelectMode: "move" | "copy";
  weightProfile: SceneWeightProfile | null;
};

type FieldReviewState = {
  scenes: FieldScene[];
  jpgBaseDirectory: FileSystemDirectoryHandle | null;
  rawFiles: SplitRawFile[];
  rawCount: number;
  boundaryDecisions: SceneBoundaryDecision[];
  sceneCorrections: SceneCorrection[];
  accuracyReport: AccuracyReport | null;
  mergeCandidates: SceneMergeCandidate[];
  mergeDecisions: MergeDecision[];
};

export function usePhotoSortingFieldActions({
  rootDirectory,
  departmentResolved,
  announceCompletion,
  chatTask,
  selectedPaths,
  settings,
  review,
  cancelRef,
  classificationAbortRef,
  updateProgress,
  setStep,
  setDirectoryError,
  setDepartmentPickerOpen,
  setBridgePlanSummary,
  setCopyLog,
  setBoundaryDecisions,
  setSceneCorrections,
  setClassificationJobState,
  setRawCount,
  setRawFiles,
  setScenes,
  setJpgBaseDirectory,
  setStats,
  analyzeScenes,
}: {
  rootDirectory: FileSystemDirectoryHandle | null;
  departmentResolved: boolean;
  announceCompletion: boolean;
  chatTask?: BridgeChatTaskHandoff;
  selectedPaths?: readonly string[];
  settings: FieldClassificationSettings;
  review: FieldReviewState;
  cancelRef: MutableRefObject<boolean>;
  classificationAbortRef: MutableRefObject<AbortController | null>;
  updateProgress: (next: PhotoClassificationProgress) => void;
  setStep: StateSetter<number>;
  setDirectoryError: StateSetter<string>;
  setDepartmentPickerOpen: StateSetter<boolean>;
  setBridgePlanSummary: StateSetter<{ sceneCount: number; jpgCount: number; reviewCount: number } | null>;
  setCopyLog: StateSetter<string[]>;
  setBoundaryDecisions: StateSetter<SceneBoundaryDecision[]>;
  setSceneCorrections: StateSetter<SceneCorrection[]>;
  setClassificationJobState: StateSetter<ClassificationJobState>;
  setRawCount: StateSetter<number>;
  setRawFiles: StateSetter<SplitRawFile[]>;
  setScenes: StateSetter<FieldScene[]>;
  setJpgBaseDirectory: StateSetter<FileSystemDirectoryHandle | null>;
  setStats: StateSetter<FieldStats | null>;
  analyzeScenes: (scenes: FieldScene[]) => Promise<FieldScene[]>;
}) {
  const {
    department,
    gapMinutes,
    fastAnalyzeMode,
    aiNamingEnabled,
    departmentLogicEnabled,
    qualityAnalysisEnabled,
    profileClassificationEnabled,
    rawSelectMode,
    weightProfile,
  } = settings;
  const {
    scenes,
    jpgBaseDirectory,
    rawFiles,
    rawCount,
    boundaryDecisions: currentBoundaryDecisions,
    sceneCorrections: currentSceneCorrections,
    accuracyReport,
    mergeCandidates,
    mergeDecisions,
  } = review;

  const classifyField = useCallback(async () => {
    if (!rootDirectory) return;
    if (!departmentResolved) {
      setDirectoryError("진료과를 확인해야 분류를 시작할 수 있습니다.");
      setDepartmentPickerOpen(true);
      return;
    }

    setBridgePlanSummary(null);
    setStep(1);
    cancelRef.current = false;
    setCopyLog([]);
    setBoundaryDecisions([]);
    setSceneCorrections([]);

    try {
      if (chatTask) reportBridgeChatJob(chatTask, "running", "분류할 JPG를 확인하고 있습니다.", 0, selectedPaths?.length, cancelRef);
      else useBackgroundJobsStore.getState().startJob({
        id: PHOTO_CLASSIFY_JOB_ID,
        label: "사진 분류 중",
        cur: 0,
        total: 0,
        status: "running",
        returnPath: "/photo-sorting?mode=classification",
        cancelRef,
      });
      classificationAbortRef.current?.abort();
      const abortController = new AbortController();
      classificationAbortRef.current = abortController;
      const classification = await runBrowserFieldClassification({
        rootDirectory,
        department,
        gapMinutes,
        fastAnalyzeMode,
        aiNamingEnabled,
        departmentLogicEnabled,
        weightProfile,
        signal: abortController.signal,
        isCancelled: () => cancelRef.current,
        onStateChange: setClassificationJobState,
        onProgress: (progress) => {
          updateProgress(progress);
          reportBridgeChatJob(chatTask, "running", progress.msg, progress.cur, progress.total);
        },
        dependencies: chatTask ? {
          splitFiles: async (directory) => {
            const entries = await listStandaloneLocalJpgs(directory, selectedPaths);
            const jpgFiles = [];
            for (const { name, handle } of entries) {
              const file = await handle.getFile();
              jpgFiles.push({ name, handle, file, mtime: file.lastModified, fileSize: file.size });
            }
            return { rawFiles: [], jpgFiles };
          },
        } : undefined,
        onFilesScanned: (rawFiles) => {
          setRawCount(rawFiles.length);
          setRawFiles(rawFiles);
        },
      });
      setBoundaryDecisions(classification.boundaryDecisions);
      setCopyLog(classification.logs);
      if (classification.status === "cancelled") {
        if (chatTask) reportBridgeChatJob(chatTask, "cancelled", "사진 분류를 중지했습니다.");
        else useBackgroundJobsStore.getState().finishJob(PHOTO_CLASSIFY_JOB_ID, "cancelled");
        return;
      }

      const only = chatTask?.options.classification;
      const needsTypes = only && only !== "all";
      const classified = needsTypes ? await analyzeScenes(classification.scenes) : classification.scenes;
      if (cancelRef.current) {
        reportBridgeChatJob(chatTask, "cancelled", "사진 분류를 중지했습니다.");
        return;
      }
      const newScenes = scenesForRequestedOnly(classified, only);
      if (chatTask && !newScenes.length) {
        reportBridgeChatJob(chatTask, "done", needsTypes ? `${only}에 해당하는 분류 장면이 없습니다.` : "분류할 JPG가 없습니다.");
      }
      setScenes(newScenes);
      setStep(2);
      if (!chatTask) useBackgroundJobsStore.getState().finishJob(PHOTO_CLASSIFY_JOB_ID, "done");

      if (announceCompletion && !chatTask) {
        const needsReviewCount = newScenes.filter((scene) => scene.boundaryBefore?.needsReview).length;
        const summary = `사진 분류 완료\n\n총 사진 ${classification.total}장\n분류 Scene ${newScenes.length}개${needsReviewCount > 0 ? `\n확인 필요 ${needsReviewCount}개` : ""}`;
        useOliviaConversationStore.getState().appendMessage({
          id: crypto.randomUUID(),
          role: "assistant",
          content: summary,
          blocks: [{ type: "text", text: summary }],
          createdAt: new Date().toISOString(),
          status: "complete",
        });
      }

      if (!chatTask && newScenes.length > 0 && (
        (fastAnalyzeMode && (aiNamingEnabled || departmentLogicEnabled))
        || (department === "dermatology" && departmentLogicEnabled)
      )) {
        void analyzeScenes(newScenes);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setCopyLog((previous) => [
        ...previous,
        `❌ 오류: 사진 분류를 진행하지 못했습니다 — ${message}`,
      ]);
      setClassificationJobState("WAITING_REVIEW");
      if (chatTask) reportBridgeChatJob(chatTask, "error", message);
      else useBackgroundJobsStore.getState().finishJob(PHOTO_CLASSIFY_JOB_ID, "error");
    }
  }, [
    analyzeScenes,
    aiNamingEnabled,
    announceCompletion,
    cancelRef,
    chatTask,
    classificationAbortRef,
    department,
    departmentLogicEnabled,
    departmentResolved,
    fastAnalyzeMode,
    gapMinutes,
    rootDirectory,
    selectedPaths,
    setBoundaryDecisions,
    setBridgePlanSummary,
    setClassificationJobState,
    setCopyLog,
    setDepartmentPickerOpen,
    setDirectoryError,
    setRawCount,
    setRawFiles,
    setSceneCorrections,
    setScenes,
    setStep,
    updateProgress,
    weightProfile,
  ]);

  const confirmScenes = useCallback(async () => {
    if (!rootDirectory) return;
    setStep(3);
    setClassificationJobState("APPROVED");
    try {
      updateProgress({ cur: 0, total: 0, msg: "폴더 정리 중..." });
      const result = await runBrowserFieldReviewConfirmation({
        rootDirectory,
        scenes,
        jpgBaseDirectory,
        rawFiles,
        rawCount,
        fastAnalyzeMode,
        qualityAnalysisEnabled,
        profileClassificationEnabled,
        boundaryDecisions: currentBoundaryDecisions,
        sceneCorrections: currentSceneCorrections,
        accuracyReport,
        mergeCandidates,
        mergeDecisions,
        department,
        departmentDisplayName: DEPARTMENT_DISPLAY[department],
        gapMinutes,
        departmentLogicEnabled,
        aiNamingEnabled,
        rawSelectMode,
        isCancelled: () => cancelRef.current,
        onOutputProgress: ({ completed, total, message }) => {
          updateProgress({ cur: completed, total, msg: message });
          reportBridgeChatJob(chatTask, "running", message, completed, total);
        },
        onSecondaryProgress: ({ current, total, fileName }) => {
          updateProgress({ cur: current, total, msg: `분석: ${fileName}` });
        },
        onScenesUpdated: setScenes,
      });
      setJpgBaseDirectory(result.jpgBaseDirectory);
      setScenes(result.scenes);
      setStats(result.stats);
      if (result.failedOperationCount > 0) {
        setCopyLog((previous) => [
          ...previous,
          `⚠️ 실패 ${result.failedOperationCount}건 — REPORT/file_operation_journal.json 확인`,
        ]);
      }
      setStep(4);
      const fileCount = result.scenes.reduce((total, scene) => total + scene.fileCount, 0);
      reportBridgeChatJob(chatTask, cancelRef.current ? "cancelled" : result.failedOperationCount ? "error" : "done",
        `JPG ${fileCount}장 · 장면 ${result.scenes.length}개 분류 · 오류 ${result.failedOperationCount}건`, fileCount, fileCount);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setCopyLog((previous) => [
        ...previous,
        `❌ 오류: 폴더 정리를 완료하지 못했습니다 — ${message}`,
        "일부 파일은 이미 이동됐을 수 있어요 — REPORT 폴더의 file_operation_journal.json을 확인해주세요.",
      ]);
      setStep(2);
      setClassificationJobState("WAITING_REVIEW");
      reportBridgeChatJob(chatTask, "error", message);
    }
  }, [
    accuracyReport,
    aiNamingEnabled,
    cancelRef,
    chatTask,
    currentBoundaryDecisions,
    currentSceneCorrections,
    department,
    departmentLogicEnabled,
    fastAnalyzeMode,
    gapMinutes,
    jpgBaseDirectory,
    mergeCandidates,
    mergeDecisions,
    profileClassificationEnabled,
    qualityAnalysisEnabled,
    rawCount,
    rawFiles,
    rawSelectMode,
    rootDirectory,
    scenes,
    setClassificationJobState,
    setCopyLog,
    setJpgBaseDirectory,
    setScenes,
    setStats,
    setStep,
    updateProgress,
  ]);

  return { classifyField, confirmScenes };
}
