"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import PhotoSourcePicker from "@/components/photo-classifier/PhotoSourcePicker";
import { PHOTO_TASK_JOBS_CHANGED } from "@/components/olivia-os/usePhotoTaskJobs";
import Modal from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/workspace-shell/Feedback";
import type { BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import {
  BRIDGE_FILE_ACTION, BRIDGE_FILE_ACTION_LABEL, BRIDGE_TRASH_FOLDER,
  bridgeRenamedFileName, type BridgeFileAction, type BridgeFileActionResult, type BridgeRemoteFileAction,
} from "@/lib/photo-bridge/fileActions";
import { applyBridgeLocalFileAction } from "@/lib/photo-bridge/localFileActions";
import { RAW_PHOTO_EXTENSIONS } from "@/lib/photo/extensions";
import { findBridgeNasFolderLink, readBridgeNasFolderLinks, requestBridgeFolderTrailPermission } from "@/lib/photo-bridge/recentFolder";
import { usePhotoFolderPicker } from "@/lib/photo/useFolderPicker";
import styles from "./OliviaBridgeWorkspace.module.css";

type FileActionRequest = {
  action: BridgeFileAction;
  files: readonly BridgeJpgFile[];
  folder: FileSystemDirectoryHandle | null;
  remotePath?: string;
  folderGeneration: number;
};

type FileJob = {
  id: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED";
  result?: BridgeFileActionResult;
  error?: string;
  message?: string;
};

async function readFileJob(response: Response): Promise<FileJob> {
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok || typeof body.job?.id !== "string") {
    throw new Error(body?.error ?? "Mac Studio 파일 작업을 확인하지 못했습니다.");
  }
  return body.job;
}

async function runRemoteFileAction(payload: BridgeRemoteFileAction): Promise<BridgeFileActionResult> {
  let job = await readFileJob(await fetch("/api/remote-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: BRIDGE_FILE_ACTION, payload }),
    signal: AbortSignal.timeout(15_000),
  }));
  const endpoint = "/api/remote-jobs?id=" + encodeURIComponent(job.id);
  const deadline = Date.now() + 10 * 60_000;
  window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
  let errors = 0;
  try {
    while ((job.status === "QUEUED" || job.status === "RUNNING") && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      try {
        job = await readFileJob(await fetch(endpoint, { cache: "no-store", signal: AbortSignal.timeout(8_000) }));
        errors = 0;
      } catch {
        if (++errors >= 3) throw new Error("작업은 접수되었습니다. 머리줄 [작업]에서 결과를 확인해 주세요.");
      }
    }
    if (job.status === "FAILED") {
      const reason = job.error || job.message || "Mac Studio 파일 작업에 실패했습니다.";
      throw new Error(reason.includes("지원하지 않는 Worker action") ? "Mac Studio의 Olivia Worker를 업데이트해 주세요." : reason);
    }
    if (job.status === "CANCELED") throw new Error(`파일 ${job.result?.completed ?? 0}개 완료 후 작업을 취소했습니다.`);
    if (job.status !== "COMPLETED" || !job.result) throw new Error("머리줄 [작업]에서 파일 처리 결과를 확인해 주세요.");
    return job.result;
  } finally {
    window.dispatchEvent(new Event(PHOTO_TASK_JOBS_CHANGED));
  }
}

function RenameDialog({ name, onClose, onRename }: { name: string; onClose: () => void; onRename: (stem: string) => void }) {
  const dot = name.lastIndexOf(".");
  const [value, setValue] = useState(name.slice(0, dot));
  const [error, setError] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    try {
      bridgeRenamedFileName(name, value);
      onRename(value);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "새 파일 이름을 확인해 주세요.");
    }
  };
  return <Modal open onClose={onClose} title="이름 바꾸기" width={420}>
    <form className={styles.photoRenameForm} onSubmit={submit}>
      <label>새 파일 이름
        <span><input autoFocus value={value} onFocus={(event) => event.currentTarget.select()} onChange={(event) => { setValue(event.target.value); setError(""); }} />
        <small>{name.slice(dot)}</small></span>
      </label>
      {error ? <p role="alert">{error}</p> : null}
      <div><button type="button" className="pc-btn pc-btn--secondary" onClick={onClose}>취소</button>
        <button type="submit" className="pc-btn pc-btn--primary">이름 바꾸기</button></div>
    </form>
  </Modal>;
}

export function useOliviaBridgeFileActions({ getFolderLoadGeneration, refresh, notify }: {
  getFolderLoadGeneration: () => number;
  refresh: () => void;
  notify: (message: string, duration?: number) => void;
}) {
  const picker = usePhotoFolderPicker();
  const [pending, setPending] = useState<FileActionRequest>();
  const [working, setWorking] = useState(false);
  const active = useRef(false);
  const close = useCallback(() => setPending(undefined), []);
  useEffect(() => {
    if (picker.error) notify(picker.error, 8_000);
  }, [notify, picker.error]);

  const run = async (request: FileActionRequest, destination?: FileSystemDirectoryHandle | string, renameStem?: string) => {
    if (active.current) return;
    active.current = true;
    setWorking(true);
    close();
    const label = BRIDGE_FILE_ACTION_LABEL[request.action];
    notify(`파일 ${request.files.length.toLocaleString("ko-KR")}개 ${label} 작업 중`);
    try {
      if (request.folderGeneration !== getFolderLoadGeneration()) throw new Error("열린 폴더가 바뀌었습니다. 작업할 파일을 다시 선택해 주세요.");
      let result: BridgeFileActionResult;
      if (request.remotePath) {
        result = await runRemoteFileAction({
          action: request.action, source: request.remotePath,
          files: request.files.map(({ relativePath, size, lastModified }) => ({ relativePath, size, lastModified })),
          ...(typeof destination === "string" ? { destination } : {}), ...(renameStem ? { renameStem } : {}),
        });
      } else {
        const folder = request.folder;
        if (!folder) throw new Error("사진이 든 폴더를 먼저 열어 주세요.");
        if (request.action !== "copy") {
          const permission = await requestBridgeFolderTrailPermission([{ name: folder.name, handle: folder }], "readwrite");
          if (permission !== "granted") throw new Error("이 폴더의 파일 변경 권한을 허용해 주세요.");
        }
        result = await applyBridgeLocalFileAction({
          ...request, folder, destination: typeof destination === "string" ? undefined : destination, renameStem,
        });
      }
      const summary = `파일 ${result.completed.toLocaleString("ko-KR")}개 ${label} 완료`;
      const firstFailure = result.failures[0];
      notify(firstFailure ? `${summary} · 실패 ${result.failures.length}개 · ${firstFailure.name} ${firstFailure.message}`
        : result.trashPath ? `${summary} · 휴지통 ${result.trashPath}` : summary, 8_000);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : `${label} 작업을 끝내지 못했습니다.`, 8_000);
    } finally {
      if (request.action !== "copy" && request.folderGeneration === getFolderLoadGeneration()) refresh();
      active.current = false;
      setWorking(false);
    }
  };

  const begin = async (request: FileActionRequest) => {
    if (active.current || pending) return;
    if (!request.remotePath && request.files.some(({ name }) => RAW_PHOTO_EXTENSIONS.has(name.split(".").at(-1)?.toLowerCase() ?? ""))) {
      const link = request.folder ? await findBridgeNasFolderLink(request.folder, await readBridgeNasFolderLinks().catch(() => [])).catch(() => undefined) : undefined;
      if (!link || link.sourceKind === "local") {
        notify("RAW 파일 작업은 Mac Studio의 사진 폴더를 열고 실행해 주세요.", 8_000);
        return;
      }
      request = { ...request, remotePath: [link.selection.path, ...link.childNames].join("/") };
    }
    if (request.action === "rename" || request.action === "trash" || request.remotePath) {
      setPending(request);
      return;
    }
    active.current = true;
    setWorking(true);
    const destination = await picker.pick("readwrite", { startIn: request.folder ?? undefined });
    active.current = false;
    setWorking(false);
    if (destination) await run(request, destination);
  };
  const dialogs = pending && (pending.action === "rename" ? <RenameDialog name={pending.files[0].name} onClose={close}
    onRename={(stem) => void run(pending, undefined, stem)} />
    : pending.action === "trash" ? createPortal(<ConfirmDialog title={`파일 ${pending.files.length}개를 삭제할까요?`}
      description={`선택한 파일을 현재 폴더 안의 Bridge 휴지통(${BRIDGE_TRASH_FOLDER})으로 옮깁니다. Finder에서 숨김 항목을 표시하면 복원할 수 있습니다.`}
      confirmLabel="휴지통으로 이동" onConfirm={() => void run(pending)} onCancel={close} />, document.body)
    : <PhotoSourcePicker purpose="file-destination" onCancel={close}
      onSelectRemote={(selection) => void run(pending, selection.path)} />);
  return { begin, close, dialogs, busy: working || Boolean(pending), pickerSupported: picker.supported };
}
