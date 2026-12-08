"use client";

import { useEffect, type Dispatch, type SetStateAction } from "react";

import { formatBytes } from "@/components/olivia-bridge/OliviaBridgeMedia";
import type { OliviaBridgeSelectionContext } from "@/lib/photo-bridge/sharedSelection";
import type { BridgeFolderScan } from "@/lib/photo-bridge/bridgeFiles";
import { saveBridgeLocalFolderMarks } from "@/lib/photo-bridge/folderSession";
import type { BridgeColorLabels, BridgeRatingEdits } from "@/lib/photo-bridge/labels";
import { emitShellSelection } from "@/lib/olivia/desktop/shellSelection";
import { useOliviaContextStore } from "@/lib/store/oliviaContextStore";

type BridgeFocusedFile = {
  id: string;
  name: string;
  extension: string;
  size: number;
};

export function useOliviaBridgeWorkspaceSync({
  active,
  focusedIndex,
  visibleJpgs,
  focusedPhoto,
  visiblePlainFiles,
  focusedPlainFile,
  folderPath,
  localScan,
  scanReady,
  selectedJpgCount,
  bridgeContext,
  clientId,
  workflowRunId,
  ratings,
  ratingEdits,
  colorLabels,
  excludedIds,
  setFocusedId,
  setAnchorId,
  setFocusedPlainId,
  setPreviewSize,
}: {
  active: boolean;
  focusedIndex: number;
  visibleJpgs: readonly BridgeFocusedFile[];
  focusedPhoto: BridgeFocusedFile | null;
  visiblePlainFiles: readonly BridgeFocusedFile[];
  focusedPlainFile: BridgeFocusedFile | null;
  folderPath: string;
  localScan: BridgeFolderScan | null;
  scanReady: boolean;
  selectedJpgCount: number;
  bridgeContext?: OliviaBridgeSelectionContext;
  clientId?: string;
  workflowRunId?: string;
  ratings: Readonly<Record<string, number>>;
  ratingEdits: Readonly<BridgeRatingEdits>;
  colorLabels: Readonly<BridgeColorLabels>;
  excludedIds: ReadonlySet<string>;
  setFocusedId: Dispatch<SetStateAction<string | null>>;
  setAnchorId: Dispatch<SetStateAction<string | null>>;
  setFocusedPlainId: Dispatch<SetStateAction<string | null>>;
  setPreviewSize: Dispatch<SetStateAction<{ width: number; height: number } | undefined>>;
}) {
  useEffect(() => {
    if (focusedIndex >= 0) return;
    const next = visibleJpgs[0] ?? null;
    setFocusedId(next?.id ?? null);
    setAnchorId(next?.id ?? null);
    setPreviewSize(undefined);
  }, [focusedIndex, setAnchorId, setFocusedId, setPreviewSize, visibleJpgs]);

  useEffect(() => {
    if (focusedPlainFile || !visiblePlainFiles.length) return;
    setFocusedPlainId(visiblePlainFiles[0].id);
  }, [focusedPlainFile, setFocusedPlainId, visiblePlainFiles]);

  useEffect(() => {
    if (!active) return;
    const context = useOliviaContextStore.getState();
    context.setWorkspace("photo-sort", folderPath || undefined);
    context.setSelection(
      focusedPhoto ? "file" : focusedPlainFile ? "file" : undefined,
      focusedPhoto?.id ?? focusedPlainFile?.id,
    );
  }, [active, focusedPhoto, focusedPlainFile, folderPath]);

  useEffect(() => {
    if (!bridgeContext) return;
    useOliviaContextStore.getState().setBridgeSelection(bridgeContext);
    return () => {
      const state = useOliviaContextStore.getState();
      if (state.bridgeSelection === bridgeContext) state.setBridgeSelection(undefined);
    };
  }, [bridgeContext]);

  useEffect(() => {
    if (!active) return;
    const focused = focusedPhoto ?? focusedPlainFile;
    if (!focused && !bridgeContext) {
      emitShellSelection({ clear: true, sourceAppId: "olivia-bridge", sourceWindowId: "olivia-bridge" });
      return;
    }
    emitShellSelection({
      sourceAppId: "olivia-bridge",
      sourceWindowId: "olivia-bridge",
      itemId: focused?.id ?? bridgeContext!.folderKey,
      title: focused?.name ?? folderPath,
      subtitle: focused ? `${focused.extension} · ${formatBytes(focused.size)} · 선택 JPG ${selectedJpgCount}장` : undefined,
      next: focusedPhoto ? "미리보기와 별점, 선택 상태를 확인합니다." : "RAW와 사이드카 파일 정보를 확인합니다.",
      appId: "olivia-bridge",
      context: {
        clientId,
        workflowRunId,
        projectId: workflowRunId,
        resourceId: folderPath || undefined,
        resourceType: "photo-folder",
        featureItemId: focused?.id,
        bridgeSelection: bridgeContext,
      },
      featureItemId: focused?.id,
    });
  }, [active, bridgeContext, clientId, focusedPhoto, focusedPlainFile, folderPath, selectedJpgCount, workflowRunId]);

  useEffect(() => {
    if (!folderPath || !scanReady) return;
    try {
      if (localScan) saveBridgeLocalFolderMarks(localStorage, folderPath, localScan, { ratings, ratingEdits, colorLabels, excludedIds });
      else localStorage.setItem(`olivia-bridge:marks:${folderPath}`, JSON.stringify({ ratings, ratingEdits, colorLabels, excluded: [...excludedIds] }));
    } catch (error) {
      void error;
    }
  }, [colorLabels, excludedIds, folderPath, localScan, ratingEdits, ratings, scanReady]);
}
