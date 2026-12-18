"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { preparePersonSelectLocalImport } from "@/lib/person-select/uploadClient";
import { usePersonSelectUploadManager } from "@/components/person-select/upload/PersonSelectUploadManager";
import {
  collectLocalPersonSelectFileList,
  collectLocalPersonSelectFolder,
  type LocalPersonSelectScan,
  type PersonSelectImportLayout,
} from "@/lib/person-select/localImport";

export function usePersonSelectLocalOriginalImport({
  eventId,
  projectTitle,
  layout,
  load,
  onComplete,
  setMessage,
  setResult,
}: {
  eventId: string;
  projectTitle: string;
  layout: PersonSelectImportLayout;
  load: () => Promise<void>;
  onComplete: () => void;
  setMessage: (message: string) => void;
  setResult: (result: Record<string, unknown> | null) => void;
}) {
  const [localFolderName, setLocalFolderName] = useState("");
  const [localScan, setLocalScan] = useState<LocalPersonSelectScan | null>(null);
  const [scanningLocal, setScanningLocal] = useState(false);
  const [startingLocal, setStartingLocal] = useState(false);
  const [cancelingLocal, setCancelingLocal] = useState(false);
  const localInputRef = useRef<HTMLInputElement>(null);
  const handledUploadJobRef = useRef<string | null>(null);
  const uploadManager = usePersonSelectUploadManager();

  const eventUploadJob = uploadManager.jobs.find((job) => job.event_id === eventId) ?? null;
  const localActive = eventUploadJob?.status === "queued" || eventUploadJob?.status === "uploading";
  const localBusy = scanningLocal || startingLocal || (localActive && !eventUploadJob.needs_file_reselection);
  const canCancelLocal = localActive || eventUploadJob?.status === "paused";
  const localProgress = eventUploadJob
    ? { current: eventUploadJob.success_count, total: eventUploadJob.total_count, fileName: "" }
    : { current: 0, total: 0, fileName: "" };

  useEffect(() => {
    if (!eventUploadJob || !["completed", "partial_failed", "failed", "canceled"].includes(eventUploadJob.status)) return;
    const completion = `${eventUploadJob.id}:${eventUploadJob.status}:${eventUploadJob.success_count}`;
    if (handledUploadJobRef.current === completion) return;
    handledUploadJobRef.current = completion;
    setResult({
      photoCount: eventUploadJob.total_count,
      importedCount: eventUploadJob.success_count,
      failedCount: eventUploadJob.failed_count,
      message: eventUploadJob.status === "completed"
        ? "사진 업로드가 완료됐어요."
        : eventUploadJob.status === "partial_failed"
          ? "일부 사진을 올리지 못했어요."
          : eventUploadJob.status === "canceled"
            ? "업로드를 취소했습니다. 이미 올린 사진은 보관됩니다."
            : "사진 업로드에 실패했어요.",
    });
    void load();
    if (eventUploadJob.status === "completed") onComplete();
  }, [eventUploadJob, load, onComplete, setResult]);

  const selectLocalFolder = useCallback(async () => {
    const showDirectoryPicker = (window as Window & {
      showDirectoryPicker?: (options?: { mode?: "read" }) => Promise<FileSystemDirectoryHandle>;
    }).showDirectoryPicker;
    if (!showDirectoryPicker) {
      localInputRef.current?.click();
      return;
    }
    try {
      // 폴더 선택기는 사용자 클릭의 첫 await에서 바로 열어야 브라우저가 차단하지 않는다.
      const directory = await showDirectoryPicker({ mode: "read" });
      setMessage("");
      setLocalScan(null);
      setLocalFolderName(directory.name);
      setResult(null);
      setScanningLocal(true);
      const selected = await collectLocalPersonSelectFolder(directory, layout);
      setLocalFolderName(selected.folderName);
      setLocalScan(selected.scan);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") return;
      setLocalFolderName("");
      const message = cause instanceof Error ? cause.message : "로컬 폴더를 읽지 못했습니다.";
      setMessage(message);
      setResult({ error: message });
    } finally {
      setScanningLocal(false);
    }
  }, [layout, setMessage, setResult]);

  const selectLocalFileList = useCallback((files: FileList | null) => {
    if (!files?.length) return;
    setLocalScan(null);
    setLocalFolderName("");
    try {
      const selected = collectLocalPersonSelectFileList(files, layout);
      setMessage("");
      setLocalFolderName(selected.folderName);
      setLocalScan(selected.scan);
      setResult(null);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "로컬 폴더를 읽지 못했습니다.";
      setMessage(message);
      setResult({ error: message });
    } finally {
      if (localInputRef.current) localInputRef.current.value = "";
    }
  }, [layout, setMessage, setResult]);

  const hasLocalOriginals = Boolean(localScan?.files.length || localScan?.additionalFolders?.length);
  const startLocalImport = useCallback(async () => {
    if (localBusy || cancelingLocal) return;
    if (!localScan || !hasLocalOriginals) {
      setMessage("사진 또는 하위 폴더를 선택해 주세요.");
      return;
    }
    setMessage("");
    setResult(null);
    setStartingLocal(true);
    try {
      if (!localScan.files.length) {
        await preparePersonSelectLocalImport(eventId, layout, [], localScan.additionalFolders);
        setResult({ folderCount: localScan.folderCount, photoCount: 0, importedCount: 0, message: "하위 폴더를 저장했습니다." });
        await load();
        onComplete();
        return;
      }
      if (eventUploadJob && !["completed", "canceled"].includes(eventUploadJob.status) && (eventUploadJob.needs_file_reselection || eventUploadJob.failed_count > 0)) {
        await uploadManager.reattachLocalFiles(eventUploadJob.id, localScan);
        setResult({ message: "완료된 사진은 건너뛰고 남은 사진을 이어서 올립니다." });
      } else {
        await uploadManager.startLocalUpload({
          eventId,
          projectTitle,
          layout,
          sourceName: localFolderName || "로컬 폴더",
          scan: localScan,
        });
        setResult({ message: "업로드를 시작했어요. 다른 OS 앱으로 이동해도 이 탭이 열려 있는 동안 계속됩니다." });
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "로컬 사진 가져오기에 실패했습니다.";
      setMessage(message);
      setResult({ error: message });
    } finally {
      setStartingLocal(false);
    }
  }, [cancelingLocal, eventId, eventUploadJob, layout, localBusy, localFolderName, localScan, hasLocalOriginals, load, onComplete, projectTitle, setMessage, setResult, uploadManager]);

  const cancelLocalImport = useCallback(async () => {
    if (!eventUploadJob || !canCancelLocal || cancelingLocal) return;
    setMessage("");
    setCancelingLocal(true);
    try {
      await uploadManager.cancel(eventUploadJob.id);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "업로드를 취소하지 못했습니다.");
    } finally {
      setCancelingLocal(false);
    }
  }, [canCancelLocal, cancelingLocal, eventUploadJob, setMessage, uploadManager]);

  const resumeLocalImport = useCallback(async () => {
    if (!eventUploadJob) return;
    try {
      await uploadManager.resume(eventUploadJob.id);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "업로드를 계속하지 못했습니다.");
    }
  }, [eventUploadJob, setMessage, uploadManager]);

  const clearLocalSelection = useCallback(() => {
    setLocalFolderName("");
    setLocalScan(null);
  }, []);

  return {
    localFolderName,
    localScan,
    hasLocalOriginals,
    localInputRef,
    eventUploadJob,
    localBusy,
    scanningLocal,
    canCancelLocal,
    cancelingLocal,
    cancelLocalImport,
    localProgress,
    selectLocalFolder,
    selectLocalFileList,
    startLocalImport,
    resumeLocalImport,
    clearLocalSelection,
  };
}
