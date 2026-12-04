"use client";

import { X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { GalleryReadyDownload } from "./eventGalleryClient";
import styles from "./PersonSelectEventGallery.module.css";

export function GallerySaveDialog({ download, inKakaoTalk, onClose }: {
  download: GalleryReadyDownload;
  inKakaoTalk: boolean;
  onClose: () => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const { file, url, fileName } = download;
  const image = file?.type === "image/jpeg";
  const [sharing, setSharing] = useState(false);
  const [shareAvailable, setShareAvailable] = useState(() => {
    try {
      return Boolean(file && typeof navigator.share === "function" && navigator.canShare?.({ files: [file] }));
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  async function shareFile() {
    if (!file || sharing) return;
    setSharing(true);
    try {
      const share = navigator.share({ files: [file] });
      if (!share) {
        setShareAvailable(false);
        return;
      }
      await share;
      onClose();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setShareAvailable(false);
    } finally {
      setSharing(false);
    }
  }

  return <dialog ref={dialog} className={`${styles.lightbox} ${styles.saveDialog}`} aria-labelledby={titleId}
    onCancel={(event) => { event.preventDefault(); if (!sharing) onClose(); }}>
    <div className={styles.saveDialogContent}>
      <header className={styles.lightboxBar}>
        <h2 id={titleId}>{image ? "사진 저장" : "파일 저장"}</h2>
        <button type="button" className={styles.iconButton} disabled={sharing} onClick={onClose} aria-label="저장 창 닫기"><X size={22} /></button>
      </header>
      {shareAvailable ? <>
        <p className={styles.description}>iPhone 공유 메뉴에서 {image ? "‘이미지 저장’" : "‘파일에 저장’"}을 선택해 주세요.</p>
        <button type="button" className={styles.primary} disabled={sharing} onClick={() => void shareFile()}>
          {image ? "사진 앱에 저장" : "파일 저장 메뉴 열기"}
        </button>
      </> : image ? <>
        <p className={styles.description}>아래 사진을 길게 눌러 ‘이미지 저장’을 선택해 주세요.</p>
        {/* This blob is the downloadable JPEG. Keep the native image touch menu available. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={styles.savePhoto} src={url} alt="저장할 사진" />
        <a className={styles.subtleButton} href={url} download={fileName}>파일로 받기</a>
        {inKakaoTalk ? <p className={styles.description}>Safari에서 저장하려면 카카오톡 ⋮ 메뉴의 ‘다른 브라우저로 열기’를 선택해 주세요.</p> : null}
      </> : <>
        <p className={styles.description}>다운로드한 ZIP은 iPhone의 파일 앱에서 열 수 있어요.</p>
        <a className={styles.primary} href={url} download={fileName}>ZIP 받기</a>
      </>}
    </div>
  </dialog>;
}
