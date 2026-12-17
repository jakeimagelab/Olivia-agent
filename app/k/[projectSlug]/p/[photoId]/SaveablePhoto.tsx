"use client";

import { Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import css from "./PhotoDownload.module.css";

type Original = { status: "loading" | "error" } | { status: "ready"; file: File };

function canSharePhoto(file: File) {
  return typeof navigator.share === "function" && navigator.canShare?.({ files: [file] }) === true;
}

export function SaveablePhoto({ fileName, previewUrl, imageUrl, downloadUrl }: {
  fileName: string;
  previewUrl: string;
  imageUrl: string;
  downloadUrl: string;
}) {
  const photo = useRef<HTMLImageElement>(null);
  const fallback = useRef<HTMLAnchorElement>(null);
  const [original, setOriginal] = useState<Original>({ status: "loading" });
  const [originalVisible, setOriginalVisible] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const previewDecoded = photo.current?.decode?.().catch(() => undefined);

    async function loadOriginal() {
      try {
        const response = await fetch(imageUrl, { signal: controller.signal, priority: "low" });
        if (!response.ok) throw new Error("Could not load kiosk photo");
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        setOriginal({ status: "ready", file: new File([blob], fileName, { type: "image/jpeg" }) });
        await previewDecoded;
        if (!controller.signal.aborted) setOriginalVisible(true);
      } catch {
        if (!controller.signal.aborted) setOriginal({ status: "error" });
      }
    }

    void loadOriginal();
    return () => controller.abort();
  }, [fileName, imageUrl, loadAttempt]);

  async function savePhoto() {
    const file = original.status === "ready" ? original.file : null;
    if (!canSharePhoto(file ?? new File([], fileName, { type: "image/jpeg" }))) {
      fallback.current?.click();
      return;
    }
    if (!file) {
      setOriginal({ status: "loading" });
      setLoadAttempt((attempt) => attempt + 1);
      return;
    }

    setSharing(true);
    setShareError(false);
    try {
      // The original is ready before the tap, so share runs in the same user gesture.
      await navigator.share({ files: [file] });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setShareError(true);
    } finally {
      setSharing(false);
    }
  }

  const preparing = original.status === "loading";
  return <>
    {/* Keep the original photo's native long-press action available. */}
    {/* eslint-disable-next-line @next/next/no-img-element */}
    <img ref={photo} className={css.photo} src={originalVisible ? imageUrl : previewUrl} alt="받을 사진"
      crossOrigin="anonymous" fetchPriority={originalVisible ? "auto" : "high"}
      onError={originalVisible ? () => setOriginalVisible(false) : undefined} />
    <button type="button" className={css.save} disabled={preparing || sharing} onClick={() => void savePhoto()}>
      <Download size={20} aria-hidden="true" /> {preparing ? "원본 준비 중…" : "사진 저장"}
    </button>
    <a ref={fallback} href={downloadUrl} download={fileName} hidden />
    {original.status === "error" ?
      <p className={css.error} role="status">원본을 불러오지 못했어요. 사진 저장을 눌러 다시 시도해 주세요.</p> : null}
    {shareError ?
      <p className={css.error} role="status">공유 창을 열지 못했어요. 사진 저장을 눌러 다시 시도해 주세요.</p> : null}
    <p className={css.hint}>사진을 길게 눌러 &apos;사진 앱에 저장&apos;을 선택해도 돼요</p>
  </>;
}
