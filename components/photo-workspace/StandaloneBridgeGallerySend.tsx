"use client";

import { usePhotoToolProgress } from "./usePhotoToolProgress";
import { useBridgeChatAutostart } from "./useBridgeChatAutostart";
import { reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import { useState } from "react";
import { useDesktopAppLauncher } from "@/components/olivia-os/useDesktopAppLauncher";
import { useDesktopWindowMode } from "@/lib/desktopWindowContext";
import type { BridgePhotoToolTarget } from "@/lib/photo-bridge/photoToolLink";
import { listStandaloneLocalJpgs } from "@/lib/photo-bridge/standalonePhotoSources";
import { usePhotoFolderPicker } from "@/lib/photo/useFolderPicker";
import { PhotoToolButton } from "./PhotoToolTheme";
import { usePhotoToolRunCommand } from "./usePhotoToolRunCommand";
import styles from "./PhotoWorkspace.module.css";

export default function StandaloneBridgeGallerySend({ target, whole, chat }: { target: BridgePhotoToolTarget; whole: boolean; chat?: BridgeChatTaskHandoff }) {
  const launch = useDesktopAppLauncher();
  const desktop = useDesktopWindowMode();
  const { pick, error: pickerError, supported } = usePhotoFolderPicker();
  const [root, setRoot] = useState(target.root);
  const [title, setTitle] = useState(`${target.row?.local_label ?? target.nasPath ?? target.localPath ?? ""} 셀렉 갤러리`.trim());
  const [galleryId, setGalleryId] = useState("");
  const [shareLink, setShareLink] = useState("");
  const [completed, setCompleted] = useState<Set<string>>(() => new Set());
  const [total, setTotal] = useState(0);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [previewCount, setPreviewCount] = useState<number | null>(null);
  const [error, setError] = useState("");
  usePhotoToolProgress("고객 셀렉 갤러리", !chat && busy, completed.size, total, "사진 업로드 중");
  const previewReason = busy || checking ? "갤러리 작업을 처리하고 있습니다."
    : !root ? "이 Mac에서 JPG가 있는 폴더를 열어 주세요."
    : !whole && !target.row?.selected_files.length ? "선택된 JPG가 없습니다." : null;
  const sendReason = previewReason ?? (!title.trim() ? "갤러리 제목을 입력해 주세요."
    : shareLink ? "셀렉 링크를 만들었습니다." : null);

  const choose = async () => {
    const selected = await pick("read");
    if (!selected) return;
    const expected = (target.nasPath ?? target.localPath)?.split("/").at(-1);
    if (expected && selected.name.normalize("NFC") !== expected.normalize("NFC")) {
      setError(`“${expected.normalize("NFC")}” 폴더를 선택해 주세요.`);
      return;
    }
    setRoot(selected);
    setPreviewCount(null);
    setError("");
  };

  const readTarget = async (directory: FileSystemDirectoryHandle) => {
    const selectedPaths = whole ? undefined : target.row?.selected_files ?? [];
    const files = await listStandaloneLocalJpgs(directory, selectedPaths);
    if (!files.length) throw new Error("갤러리에 올릴 JPG가 없습니다.");
    // A newly granted NAS mount must agree with the saved JPGs before any upload is created.
    const sizes = target.row?.selection_state.selectedSizes ?? {};
    for (const entry of files) {
      const expected = sizes[entry.path.normalize("NFC")];
      if (expected !== undefined && (await entry.handle.getFile()).size !== expected) throw new Error(`${entry.path} 파일이 저장한 셀렉과 다릅니다.`);
    }
    setPreviewCount(files.length);
    return files;
  };

  const preview = async () => {
    if (!root || previewReason) return;
    setChecking(true);
    setError("");
    setPreviewCount(null);
    try {
      await readTarget(root);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "갤러리 대상을 확인하지 못했습니다.");
    } finally {
      setChecking(false);
    }
  };

  const send = async (command = chat) => {
    if (!root || sendReason) return;
    setBusy(true);
    setError("");
    reportBridgeChatJob(command, "running", "갤러리에 올릴 JPG를 확인하고 있습니다.");
    try {
      const files = await readTarget(root);
      setTotal(files.length);
      let id = galleryId;
      if (!id) {
        const response = await fetch("/api/select-galleries", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: title.trim(), view_mode: "bridge",
            client_id: target.row?.client_id ?? undefined, workflow_run_id: target.row?.workflow_run_id ?? undefined,
          }),
        });
        const body = await response.json().catch(() => null);
        if (!response.ok || !body?.ok || typeof body.gallery?.id !== "string") throw new Error(body?.error || "갤러리를 만들지 못했습니다.");
        id = body.gallery.id;
        setGalleryId(id);
      }
      let uploaded = completed.size;
      for (const { path, handle } of files) {
        if (completed.has(path)) continue;
        const file = await handle.getFile();
        const form = new FormData();
        form.append("files", file);
        form.append("relative_paths", path);
        const response = await fetch(`/api/select-galleries/${encodeURIComponent(id)}/upload-images`, { method: "POST", body: form });
        const body = await response.json().catch(() => null);
        if (!response.ok || body?.uploaded !== 1) throw new Error(`${path} 업로드를 확인하지 못했습니다. ${body?.error ?? ""}`.trim());
        setCompleted((current) => new Set([...current, path]));
        reportBridgeChatJob(command, "running", `${path} 업로드 완료`, ++uploaded, files.length);
      }
      const response = await fetch(`/api/select-galleries/${encodeURIComponent(id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "waiting_selection" }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || typeof payload?.gallery?.share_token !== "string") throw new Error("사진은 올라갔습니다. 갤러리의 셀렉 링크를 확인해 주세요.");
      setShareLink(`${location.origin}/select/${encodeURIComponent(payload.gallery.share_token)}`);
      reportBridgeChatJob(command, "done", `고객 셀렉 갤러리에 사진 ${uploaded}장을 올렸습니다. 작업 창에서 고객 링크를 복사할 수 있습니다.`, uploaded, files.length);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "갤러리 업로드를 마치지 못했습니다.";
      setError(message);
      reportBridgeChatJob(command, "error", message);
    } finally {
      setBusy(false);
    }
  };

  useBridgeChatAutostart(chat, !sendReason, send);
  usePhotoToolRunCommand(async (task) => {
    if (shareLink) {
      reportBridgeChatJob(task, "done", "이 갤러리의 셀렉 링크를 이미 만들었습니다.");
      return;
    }
    if (sendReason) return sendReason;
    await send(task);
  });

  return <div className={styles.workspaceLoading}>
    {!root && supported ? <PhotoToolButton onClick={() => void choose()}>이 Mac에서 같은 NAS 폴더 열기</PhotoToolButton> : null}
    {!root && !supported ? <p>로컬 파일 선택을 지원하는 브라우저에서 갤러리로 보낼 수 있습니다.</p> : null}
    <label>갤러리 제목 <input value={title} disabled={busy || Boolean(galleryId)} onChange={(event) => setTitle(event.target.value)} /></label>
    <div className={styles.aiActions}>
      <span role="status">{previewCount === null ? "" : "올릴 JPG " + previewCount.toLocaleString("ko-KR") + "장"}</span>
      <div>
        <PhotoToolButton disabledReason={previewReason} onClick={() => void preview()}>미리 확인</PhotoToolButton>
        <PhotoToolButton variant="primary" disabledReason={sendReason} onClick={() => void send()}>
          {busy ? "업로드 중…" : galleryId && completed.size === total ? "셀렉 링크 만들기" : galleryId ? "남은 사진 업로드" : "갤러리로 보내기"}
        </PhotoToolButton>
      </div>
    </div>
    {total ? <p role="status">{completed.size.toLocaleString("ko-KR")} / {total.toLocaleString("ko-KR")}장 업로드</p> : null}
    {error || pickerError ? <p role="alert">{error || pickerError}</p> : null}
    {shareLink ? <PhotoToolButton onClick={() => void navigator.clipboard.writeText(shareLink)}>고객 링크 복사</PhotoToolButton> : null}
    {galleryId ? <PhotoToolButton onClick={() => {
      const href = `/select-galleries/${encodeURIComponent(galleryId)}`;
      if (desktop) launch(href);
      else window.location.assign(href);
    }}>갤러리 열기</PhotoToolButton> : null}
  </div>;
}
