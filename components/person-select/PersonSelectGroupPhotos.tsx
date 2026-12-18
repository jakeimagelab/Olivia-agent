"use client";

import { ArrowDownToLine, ChevronLeft, Images, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { PersonSelectGroupPhoto } from "./personSelectPublicModel";
import styles from "./PersonSelectGroupPhotos.module.css";

export function PersonSelectGroupPhotos({ photos }: { photos: readonly PersonSelectGroupPhoto[] }) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const lastThumbnail = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedPhoto = selectedId ? photos.find((photo) => photo.id === selectedId) : undefined;
  const showingPreview = Boolean(selectedPhoto);

  useEffect(() => {
    if (!open) return;
    if (showingPreview) backRef.current?.focus();
    else lastThumbnail.current?.focus();
  }, [open, showingPreview]);

  if (!photos.length) return null;

  function openGallery() {
    dialogRef.current?.showModal();
    setOpen(true);
  }

  function resetGallery() {
    setOpen(false);
    setSelectedId(null);
    lastThumbnail.current = null;
  }

  return <>
    <button type="button" className={styles.openButton} onClick={openGallery} aria-label="단체사진" title="단체사진" aria-haspopup="dialog">
      <Images size={16} aria-hidden="true" />단체사진
    </button>
    <dialog ref={dialogRef} className={styles.dialog} aria-labelledby={titleId} onClose={resetGallery}>
      <header className={styles.header}>
        <div className={styles.heading}>
          <h2 id={titleId}>단체사진</h2>
          <span>{photos.length.toLocaleString("ko-KR")}장</span>
        </div>
        <button type="button" className={styles.button} onClick={() => dialogRef.current?.close()}>
          <X size={17} aria-hidden="true" />닫기
        </button>
      </header>
      {open ? <>
        <ul className={styles.grid} hidden={showingPreview}>
          {photos.map((photo) => (
            <li key={photo.id} className={styles.card}>
              <button type="button" className={styles.thumbnail} aria-label={photo.fileName + " 크게 보기"} onClick={(event) => {
                lastThumbnail.current = event.currentTarget;
                setSelectedId(photo.id);
              }}>
                {/* The authenticated photo endpoints provide ready-to-render thumbnails. */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={photo.thumbnailUrl} alt="" loading="lazy" decoding="async" />
              </button>
              <span className={styles.fileName} title={photo.fileName}>{photo.fileName}</span>
              <a className={styles.button} href={photo.downloadUrl} download={photo.fileName} aria-label={photo.fileName + " 다운로드"}>
                <ArrowDownToLine size={16} aria-hidden="true" />다운로드
              </a>
            </li>
          ))}
        </ul>
        {selectedPhoto ? <div className={styles.preview}>
          <div className={styles.previewActions}>
            <button ref={backRef} type="button" className={styles.button} onClick={() => setSelectedId(null)}>
              <ChevronLeft size={17} aria-hidden="true" />목록
            </button>
            <a className={styles.button} href={selectedPhoto.downloadUrl} download={selectedPhoto.fileName} aria-label={selectedPhoto.fileName + " 다운로드"}>
              <ArrowDownToLine size={16} aria-hidden="true" />다운로드
            </a>
          </div>
          <span className={styles.fileName} title={selectedPhoto.fileName}>{selectedPhoto.fileName}</span>
          {/* The authenticated photo endpoint serves the preview and preserves its aspect ratio. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img key={selectedPhoto.id} src={selectedPhoto.previewUrl} alt={selectedPhoto.fileName} decoding="async" />
        </div> : null}
      </> : null}
    </dialog>
  </>;
}
