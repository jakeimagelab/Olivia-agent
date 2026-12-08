"use client";
/* eslint-disable @next/next/no-img-element */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, CheckCircle2, EyeOff, FolderOpen, Loader2, MoveRight, ScanSearch, Sparkles, Undo2, X } from "lucide-react";
import { resolveBridgeLocalJpgs } from "@/lib/photo-bridge/standaloneLocalFiles";
import { METADATA_SELECT_JPG_EXTENSIONS } from "@/lib/metadataSelect/matcher";
import { transferFilesSafely, type MetadataFileTransfer } from "@/lib/metadataSelect/fileOperations";
import {
  isTcutCandidate,
  tcutReasonLabel,
  tcutReasons,
  type TcutChecks,
  type TcutReason,
  type TcutVisualAssessment,
} from "@/lib/photoTcut/analysis";
import styles from "./PhotoTcutWorkspace.module.css";
import { usePhotoToolProgress } from "./usePhotoToolProgress";
import { usePhotoFolderPicker } from "@/lib/photo/useFolderPicker";
import { reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import { PhotoToolButton } from "./PhotoToolTheme";
import { useBridgeChatAutostart } from "./useBridgeChatAutostart";
import { usePhotoToolRunCommand } from "./usePhotoToolRunCommand";

type TcutTab = "ai" | "manual";
type Phase = "idle" | "scanning" | "ready" | "moving" | "done" | "failed";

type TcutPhoto = {
  name: string;
  handle: FileSystemFileHandle;
  parent: FileSystemDirectoryHandle;
  thumbnail: string;
  thumbnailBlob: Blob;
  blurScore: number;
  assessment: TcutVisualAssessment | null;
  reasons: TcutReason[];
  selected: boolean;
};

type VisionResult = TcutVisualAssessment & { name: string };

const ALL_CHECKS: TcutChecks = { eyesClosed: true, blur: true, faceUnreadableLighting: true };

function isPhoto(name: string): boolean {
  return METADATA_SELECT_JPG_EXTENSIONS.has(name.split(".").pop()?.toLowerCase() ?? "");
}

function releaseObjectUrl(url: string | null | undefined): void {
  if (url) URL.revokeObjectURL(url);
}

async function makePreview(file: File): Promise<{ thumbnail: string; thumbnailBlob: Blob; blurScore: number }> {
  const source = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error(`${file.name} 이미지를 읽지 못했습니다.`));
      element.src = source;
    });
    const max = 320;
    const scale = Math.min(max / image.width, max / image.height, 1);
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("이미지 분석 캔버스를 만들지 못했습니다.");
    context.drawImage(image, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    const gray = new Float32Array(width * height);
    for (let index = 0; index < gray.length; index += 1) {
      gray[index] = 0.299 * data[index * 4] + 0.587 * data[index * 4 + 1] + 0.114 * data[index * 4 + 2];
    }
    let total = 0;
    let count = 0;
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const at = y * width + x;
        const laplacian = gray[at] * 4 - gray[(y - 1) * width + x] - gray[(y + 1) * width + x] - gray[y * width + x - 1] - gray[y * width + x + 1];
        total += laplacian * laplacian;
        count += 1;
      }
    }
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((value) => value ? resolve(value) : reject(new Error("이미지 미리보기를 만들지 못했습니다.")), "image/jpeg", 0.72);
    });
    return { thumbnail: URL.createObjectURL(blob), thumbnailBlob: blob, blurScore: count ? Math.sqrt(total / count) : 0 };
  } finally {
    releaseObjectUrl(source);
  }
}

async function readPhotos(root: FileSystemDirectoryHandle, onThumbnail: (url: string) => void, selectedPaths?: readonly string[]): Promise<TcutPhoto[]> {
  const entries = selectedPaths ? (await resolveBridgeLocalJpgs(root, selectedPaths)).map(({ path, handle, parent }) => ({ name: path, handle, parent })) : [];
  if (!selectedPaths) {
    for await (const [name, handle] of (root as any).entries() as AsyncIterable<[string, FileSystemHandle]>) {
      if (handle.kind === "file" && isPhoto(name)) entries.push({ name, handle: handle as FileSystemFileHandle, parent: root });
    }
    entries.sort((left, right) => left.name.localeCompare(right.name, "ko-KR", { numeric: true, sensitivity: "base" }));
  }
  const photos: TcutPhoto[] = [];
  for (const [index, { name, handle, parent }] of entries.entries()) {
    const preview = await makePreview(await handle.getFile());
    onThumbnail(preview.thumbnail);
    photos.push({ name, handle, parent, ...preview, assessment: null, reasons: [], selected: false });
    if ((index + 1) % 20 === 0) await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  }
  return photos;
}

async function analyzeVision(photos: readonly TcutPhoto[], checks: TcutChecks): Promise<Map<string, TcutVisualAssessment>> {
  const results = new Map<string, TcutVisualAssessment>();
  if (!checks.eyesClosed && !checks.faceUnreadableLighting) return results;
  for (let start = 0; start < photos.length; start += 8) {
    const batch = photos.slice(start, start + 8);
    const images = await Promise.all(batch.map(async (photo) => ({
      name: photo.name,
      thumbnail: await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("T컷 미리보기를 읽지 못했습니다."));
        reader.onerror = () => reject(reader.error ?? new Error("T컷 미리보기를 읽지 못했습니다."));
        reader.readAsDataURL(photo.thumbnailBlob);
      }),
    })));
    const response = await fetch("/api/photo-tcut-analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        checks: { eyesClosed: checks.eyesClosed, faceUnreadableLighting: checks.faceUnreadableLighting },
        images,
      }),
    });
    const body = await response.json().catch(() => null) as { ok?: boolean; error?: string; results?: VisionResult[] } | null;
    if (!response.ok || !body?.ok || !Array.isArray(body.results)) throw new Error(body?.error || "눈·조명 분석에 실패했습니다.");
    for (const result of body.results) {
      if (typeof result?.name !== "string") continue;
      results.set(result.name, {
        eyesClosed: Boolean(result.eyesClosed),
        faceUnreadableLighting: Boolean(result.faceUnreadableLighting),
        lightingReason: typeof result.lightingReason === "string" ? result.lightingReason : null,
      });
    }
  }
  return results;
}

async function ensureWritePermission(directory: FileSystemDirectoryHandle): Promise<void> {
  const handle = directory as any;
  if (typeof handle.queryPermission !== "function") return;
  let permission = await handle.queryPermission({ mode: "readwrite" });
  if (permission !== "granted" && typeof handle.requestPermission === "function") {
    permission = await handle.requestPermission({ mode: "readwrite" });
  }
  if (permission !== "granted") throw new Error(`${directory.name} 폴더의 읽기·쓰기 권한이 필요합니다.`);
}

function checkLabel(check: keyof TcutChecks): string {
  if (check === "eyesClosed") return "눈 감음";
  if (check === "blur") return "흔들림";
  return "조명 미발광 / 얼굴 식별 불가";
}

export default function PhotoTcutWorkspace({ rootDir, selectedPaths, chat, canAutostart }: {
  rootDir: FileSystemDirectoryHandle | null;
  selectedPaths?: readonly string[];
  chat?: BridgeChatTaskHandoff;
  canAutostart?: boolean;
}) {
  const { pick: pickPhotoFolder, error: folderPickerError } = usePhotoFolderPicker();
  // T컷에서 바꾼 폴더는 이 작업 안에서만 사용한다. 이름변경 등 다른 작업의
  // 현재 폴더를 바꾸지 않는다.
  const [activeRoot, setActiveRoot] = useState<FileSystemDirectoryHandle | null>(rootDir);
  const [tab, setTab] = useState<TcutTab>("ai");
  const [checks, setChecks] = useState<TcutChecks>(ALL_CHECKS);
  const [photos, setPhotos] = useState<TcutPhoto[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState({ current: 0, total: 0, name: "" });
  usePhotoToolProgress("T컷 정리", !chat && (phase === "scanning" || phase === "moving"), progress.current, progress.total, progress.name);
  const scanReason = !activeRoot ? "작업 폴더를 선택해 주세요."
    : selectedPaths?.length === 0 ? "선택된 JPG가 없습니다."
    : phase === "scanning" || phase === "moving" ? "T컷 작업을 처리하고 있습니다." : null;
  const [preview, setPreview] = useState<{ name: string; source: string } | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const previewCloseRef = useRef<HTMLButtonElement>(null);
  const thumbnailUrlsRef = useRef(new Set<string>());

  const releasePhotoThumbnails = useCallback(() => {
    for (const url of thumbnailUrlsRef.current) releaseObjectUrl(url);
    thumbnailUrlsRef.current.clear();
  }, []);

  useEffect(() => {
    if (rootDir) setActiveRoot(rootDir);
  }, [rootDir]);

  useEffect(() => {
    releasePhotoThumbnails();
    setPhotos([]);
    setPhase("idle");
    setMessage("");
  }, [activeRoot, releasePhotoThumbnails, tab]);

  useEffect(() => () => {
    releasePhotoThumbnails();
    releaseObjectUrl(previewUrlRef.current);
  }, [releasePhotoThumbnails]);
  useEffect(() => { if (preview) previewCloseRef.current?.focus({ preventScroll: true }); }, [preview]);

  useEffect(() => {
    if (!folderPickerError) return;
    setMessage(folderPickerError);
    setPhase("failed");
  }, [folderPickerError]);

  const chooseFolder = async () => {
    const handle = await pickPhotoFolder("readwrite");
    if (handle) setActiveRoot(handle);
  };

  const scan = async () => {
    if (!activeRoot || scanReason) return;
    setPhase("scanning");
    setMessage("");
    releasePhotoThumbnails();
    setPhotos([]);
    reportBridgeChatJob(chat, "running", "T컷 후보를 확인하고 있습니다.");
    try {
      const source = await readPhotos(activeRoot, (url) => thumbnailUrlsRef.current.add(url), selectedPaths);
      if (tab === "manual") {
        setPhotos(source);
        setPhase("ready");
        return [];
      }
      const vision = await analyzeVision(source, checks);
      const analyzed = source.map((photo) => {
        const assessment = vision.get(photo.name) ?? null;
        const reasons = tcutReasons({ blurScore: photo.blurScore }, assessment, checks);
        return { ...photo, assessment, reasons, selected: isTcutCandidate(reasons) };
      });
      setPhotos(analyzed);
      setPhase("ready");
      const found = analyzed.filter((photo) => photo.selected);
      setMessage(`T컷 후보 ${analyzed.filter((photo) => isTcutCandidate(photo.reasons)).length.toLocaleString("ko-KR")}장을 확인했습니다. 이동 전 사진을 직접 검토하세요.`);
      return found;
    } catch (error) {
      releasePhotoThumbnails();
      setPhotos([]);
      const detail = error instanceof Error ? error.message : "T컷 분석에 실패했습니다.";
      setMessage(detail);
      reportBridgeChatJob(chat, "error", detail);
      setPhase("failed");
    }
  };

  const candidates = useMemo(() => tab === "ai" ? photos.filter((photo) => isTcutCandidate(photo.reasons)) : photos, [photos, tab]);
  const selectedCount = candidates.filter((photo) => photo.selected).length;

  const toggle = (name: string) => setPhotos((current) => current.map((photo) => photo.name === name ? { ...photo, selected: !photo.selected } : photo));
  const setAll = (selected: boolean) => {
    const names = new Set(candidates.map((photo) => photo.name));
    setPhotos((current) => current.map((photo) => names.has(photo.name) ? { ...photo, selected } : photo));
  };

  const moveToTrash = async (selected = candidates.filter((photo) => photo.selected), command = chat) => {
    if (!activeRoot || !selected.length || phase === "moving") return;
    const confirmed = window.confirm(`${selected.length.toLocaleString("ko-KR")}장 JPG를 Trash_JPG로 이동합니다.\n\n파일은 삭제하지 않고 복사 → size·SHA-256 검증 → 검증 성공 후 원본 정리 방식으로 이동합니다.\n\n계속하시겠습니까?`);
    if (!confirmed) {
      reportBridgeChatJob(command, "cancelled", "T컷 이동을 취소했습니다.");
      return;
    }
    setPhase("moving");
    setMessage("");
    setProgress({ current: 0, total: selected.length, name: "" });
    try {
      await ensureWritePermission(activeRoot);
      const trash = await (activeRoot as any).getDirectoryHandle("Trash_JPG", { create: true }) as FileSystemDirectoryHandle;
      const transfers: MetadataFileTransfer[] = selected.map((photo) => ({
        name: photo.handle.name,
        sourceDirectory: photo.parent,
        sourceHandle: photo.handle,
      }));
      await transferFilesSafely({
        transfers,
        destination: trash,
        deleteSources: true,
        onProgress: (current, total, name) => {
          setProgress({ current, total, name });
          reportBridgeChatJob(command, "running", name, current, total);
        },
      });
      const moved = new Set(selected.map((photo) => photo.name));
      for (const photo of selected) {
        releaseObjectUrl(photo.thumbnail);
        thumbnailUrlsRef.current.delete(photo.thumbnail);
      }
      setPhotos((current) => current.filter((photo) => !moved.has(photo.name)));
      setPhase("done");
      setMessage(`${selected.length.toLocaleString("ko-KR")}장 Trash_JPG 이동 완료 · 원본 바이트 검증 성공`);
      reportBridgeChatJob(command, "done", selected.length.toLocaleString("ko-KR") + "장 Trash_JPG 이동 완료", selected.length, selected.length);
    } catch (error) {
      setPhase("failed");
      setMessage(`${error instanceof Error ? error.message : "Trash_JPG 이동에 실패했습니다."}\n원본 JPG는 변경되지 않았습니다.`);
      reportBridgeChatJob(command, "error", error instanceof Error ? error.message : "Trash_JPG 이동에 실패했습니다.");
    }
  };

  useBridgeChatAutostart(chat, Boolean(canAutostart && !scanReason), async () => {
    const selected = await scan();
    if (selected?.length) await moveToTrash(selected);
    else if (selected) reportBridgeChatJob(chat, "done", "이동할 T컷 후보가 없습니다.");
  });
  const moveReason = scanReason ?? (!selectedCount ? "미리 확인에서 이동할 사진을 선택해 주세요." : null);
  usePhotoToolRunCommand(async (task) => {
    if (moveReason) return moveReason;
    await moveToTrash(undefined, task);
  });

  const openPreview = async (photo: TcutPhoto) => {
    try {
      const source = URL.createObjectURL(await photo.handle.getFile());
      releaseObjectUrl(previewUrlRef.current);
      previewUrlRef.current = source;
      setPreview({ name: photo.name, source });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "사진을 확대하지 못했습니다.");
      setPhase("failed");
    }
  };

  const closePreview = () => {
    releaseObjectUrl(previewUrlRef.current);
    previewUrlRef.current = null;
    setPreview(null);
  };

  return (
    <section className={styles.surface} aria-label="T컷 정리">
      <header className={styles.header}>
        <span className={styles.headerIcon}><EyeOff size={21} /></span>
        <div><h2>T컷 정리</h2><p>촬영 실패컷을 확인한 뒤 Trash_JPG로 정리합니다.</p></div>
        <span className={styles.folder}><FolderOpen size={14} />현재 작업 폴더: <strong>{activeRoot?.name ?? "선택 안 됨"}</strong><button type="button" onClick={() => void chooseFolder()} disabled={Boolean(selectedPaths) || phase === "scanning" || phase === "moving"}>{activeRoot ? "폴더 변경" : "폴더 선택"}</button></span>
      </header>

      <nav className={styles.tabs} role="tablist" aria-label="T컷 정리 방식">
        <button type="button" role="tab" aria-selected={tab === "ai"} onClick={() => setTab("ai")}><Sparkles size={15} />AI T컷 정리</button>
        <button type="button" role="tab" aria-selected={tab === "manual"} onClick={() => setTab("manual")}><ScanSearch size={15} />직접 T컷 정리</button>
      </nav>

      <div className={styles.body}>
        <section className={styles.controls}>
          {activeRoot ? <div className={styles.folderRow}><span><FolderOpen size={16} />{activeRoot.name}</span></div> : <p className={styles.folderHint}>오른쪽 상단의 <strong>폴더 선택</strong>에서 T컷을 확인할 JPG 폴더를 열어주세요.</p>}
          {tab === "ai" ? (
            <fieldset className={styles.checks}>
              <legend>검사 항목</legend>
              {(Object.keys(checks) as Array<keyof TcutChecks>).map((check) => <label key={check}><input type="checkbox" checked={checks[check]} onChange={(event) => setChecks((current) => ({ ...current, [check]: event.target.checked }))} disabled={phase === "scanning" || phase === "moving"} />{checkLabel(check)}</label>)}
            </fieldset>
          ) : <p className={styles.manualNote}>현재 폴더의 JPG를 직접 확인해 T컷 목록에 넣습니다. 사진은 이동 전까지 바뀌지 않습니다.</p>}
          <PhotoToolButton onClick={() => void scan()} disabledReason={scanReason}>{phase === "scanning" ? <><Loader2 size={16} className="spin-icon" />분석 중…</> : tab === "ai" ? <><Sparkles size={16} />T컷 후보 미리 확인</> : <><ScanSearch size={16} />사진 불러오기</>}</PhotoToolButton>
          {message ? <div className={`${styles.message} ${phase === "failed" ? styles.error : phase === "done" ? styles.done : ""}`}>{phase === "failed" ? <Undo2 size={15} /> : phase === "done" ? <CheckCircle2 size={15} /> : <Sparkles size={15} />}<span>{message}</span></div> : null}
        </section>

        <section className={styles.results}>
          <div className={styles.resultHeading}><div><h3>{tab === "ai" ? "T컷 후보" : "폴더 사진"}</h3><p>{phase === "ready" || phase === "done" ? `${candidates.length.toLocaleString("ko-KR")}장 · 선택 ${selectedCount.toLocaleString("ko-KR")}장` : "분석을 시작하면 후보를 표시합니다."}</p></div>{candidates.length ? <div><button type="button" onClick={() => setAll(true)}>전체 선택</button><button type="button" onClick={() => setAll(false)}>전체 해제</button></div> : null}</div>
          {phase === "moving" ? <div className={styles.progress}><Loader2 size={16} className="spin-icon" /><span>Trash_JPG 이동 및 무결성 검사 {progress.current} / {progress.total}</span><small>{progress.name}</small></div> : null}
          {candidates.length ? <div className={styles.grid}>{candidates.map((photo) => <article key={photo.name} className={`${styles.card} ${photo.selected ? styles.cardSelected : ""}`}><button type="button" className={styles.previewButton} onClick={() => void openPreview(photo)} aria-label={`${photo.name} 크게 보기`}><span className={styles.thumbnail}><img src={photo.thumbnail} alt={`${photo.name} 미리보기`} /></span></button><div className={styles.cardBody}><span className={styles.cardTitle}>{photo.name}</span><span className={styles.reasons}>{photo.reasons.length ? photo.reasons.map((reason) => <i key={reason}>{tcutReasonLabel(reason)}</i>) : <i>직접 선택</i>}</span></div><button type="button" className={styles.check} onClick={() => toggle(photo.name)} aria-pressed={photo.selected} aria-label={`${photo.name} ${photo.selected ? "T컷 이동 대상 해제" : "T컷 이동 대상으로 선택"}`}>{photo.selected ? <Check size={14} strokeWidth={3} /> : null}</button></article>)}</div> : <div className={styles.emptyResults}>{activeRoot ? "검사 대상 사진이 없습니다." : "폴더를 선택하면 사진을 바로 확인할 수 있습니다."}</div>}
        </section>
      </div>
      <footer className={styles.footer}><span>{selectedCount ? `선택한 ${selectedCount.toLocaleString("ko-KR")}장은 삭제하지 않고 Trash_JPG로 이동합니다.` : "이동할 사진을 선택하세요."}</span><PhotoToolButton variant="primary" onClick={() => void moveToTrash()}
        disabledReason={moveReason}><MoveRight size={16} />선택 {selectedCount.toLocaleString("ko-KR")}장 Trash_JPG로 이동</PhotoToolButton></footer>
      {preview ? <div className={styles.lightbox} role="dialog" aria-modal="true" aria-label={`${preview.name} 크게 보기`} onClick={closePreview} onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        closePreview();
      }}><div className={styles.lightboxContent} onClick={(event) => event.stopPropagation()}><button ref={previewCloseRef} type="button" className={styles.lightboxClose} onClick={closePreview} aria-label="닫기"><X size={20} strokeWidth={2} /></button><img src={preview.source} alt={preview.name} /><strong>{preview.name}</strong></div></div> : null}
    </section>
  );
}
