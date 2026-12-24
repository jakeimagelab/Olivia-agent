"use client";

/* eslint-disable @next/next/no-img-element -- Local thumbnails and previews use browser blob URLs. */

import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  File,
  Images,
  LoaderCircle,
  Maximize2,
  RotateCcw,
  Star,
  X,
} from "lucide-react";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";

import { readBridgePhotoFile, type BridgeJpgFile, type BridgeRawFile } from "@/lib/photo-bridge/bridgeFiles";
import {
  BRIDGE_COLOR_LABELS,
  type BridgeColorLabel,
} from "@/lib/photo-bridge/labels";
import {
  bridgeReviewDeckWindow,
  bridgeReviewLayout,
} from "@/lib/photo-bridge/reviewMode";
import type { AdobeBridgeMark } from "@/lib/selectMatch/bridgeRating";
import type { PublicPhotoQualityResult } from "@/lib/photo-quality/types";
import { subscribeBridgeThumbnail, type BridgeThumbnailPriority } from "@/lib/photo-bridge/thumbnailCache";
import styles from "./OliviaBridgeWorkspace.module.css";

export function formatBridgeTimestamp(photo: BridgeJpgFile) {
  const timestamp = photo.captureTimestamp ?? photo.lastModified;
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "촬영시각 없음";
  const formatted = new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(timestamp);
  return `${photo.timestampSource === "mtime" || !photo.timestampSource ? "수정시각" : "촬영시각"} ${formatted}`;
}

export function formatBytes(bytes: number) {
  if (bytes < 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024))}KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)}MB`;
}

export function BridgeThumbnail({
  photo,
  alt = "",
  eager = false,
  priority,
  attempt = 0,
  onFailure,
  onShown,
}: {
  photo: BridgeJpgFile;
  alt?: string;
  eager?: boolean;
  priority?: BridgeThumbnailPriority;
  attempt?: number;
  onFailure?: (message: string | undefined) => void;
  onShown?: (cached: boolean) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const sourceRef = useRef(photo);
  const priorityRef = useRef<BridgeThumbnailPriority>(priority ?? 0);
  const [result, setResult] = useState<{ id: string; attempt: number; url: string; cached: boolean }>();
  const [failure, setFailure] = useState<{ id: string; attempt: number; message: string }>();
  const subscriptionRef = useRef<ReturnType<typeof subscribeBridgeThumbnail>>(null);
  const shown = useRef<string | undefined>(undefined);
  const { id, thumbnailFolderKey, thumbnailUrl } = photo;
  const scheduled = priority !== undefined || eager;
  useEffect(() => { sourceRef.current = photo; }, [photo]);

  useEffect(() => {
    if (thumbnailUrl) return;
    let observer: IntersectionObserver | undefined;
    const load = () => {
      subscriptionRef.current = subscribeBridgeThumbnail(sourceRef.current, {
        priority: priorityRef.current,
        onUrl: (url, cached) => {
          setResult({ id, attempt, url, cached });
          setFailure(undefined);
          onFailure?.(undefined);
        },
        onError: (message) => {
          setFailure({ id, attempt, message });
          onFailure?.(message);
        },
      }, attempt > 0);
    };
    if (scheduled || !hostRef.current || typeof IntersectionObserver === "undefined") load();
    else {
      observer = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer?.disconnect();
        load();
      }, { rootMargin: "500px" });
      observer.observe(hostRef.current);
    }
    return () => {
      observer?.disconnect();
      subscriptionRef.current?.release();
      subscriptionRef.current = null;
    };
  }, [attempt, id, onFailure, scheduled, thumbnailFolderKey, thumbnailUrl]);
  useEffect(() => {
    priorityRef.current = priority ?? 0;
    subscriptionRef.current?.priority(priorityRef.current);
  }, [attempt, id, priority, thumbnailFolderKey]);

  const localResult = result?.id === id && result.attempt === attempt ? result : undefined;
  const error = failure?.id === id && failure.attempt === attempt ? failure.message : undefined;
  const url = thumbnailUrl ?? localResult?.url;

  return (
    <div ref={hostRef} className={styles.thumbnailMedia}>
      {url && !error
        ? <img src={url} alt={alt} draggable={false} decoding="async" loading={thumbnailUrl && !eager ? "lazy" : undefined} onLoad={() => {
          if (shown.current === id) return;
          shown.current = id;
          onShown?.(localResult?.cached ?? false);
        }} onError={thumbnailUrl ? undefined : () => {
          const message = "썸네일 이미지를 읽지 못했습니다.";
          setFailure({ id, attempt, message });
          onFailure?.(message);
        }} />
        : error ? <span className={styles.thumbnailReadError}><CircleAlert size={16} />썸네일을 읽지 못했습니다.</span> : <LoaderCircle className={styles.spin} size={18} aria-label="썸네일 불러오는 중" />}
    </div>
  );
}

export const BridgePhotoCard = memo(function BridgePhotoCard({
  photo,
  selected,
  customerSelected,
  customerRating,
  focused,
  adobeSelected,
  manualSelected,
  excluded,
  rating,
  colorLabel,
  quality,
  rawMark,
  thumbnailPriority,
  onThumbnailShown,
}: {
  photo: BridgeJpgFile;
  selected: boolean;
  customerSelected: boolean;
  customerRating: number;
  focused: boolean;
  adobeSelected: boolean;
  manualSelected: boolean;
  excluded: boolean;
  rating: number;
  colorLabel?: BridgeColorLabel;
  quality?: PublicPhotoQualityResult;
  rawMark?: AdobeBridgeMark;
  thumbnailPriority?: BridgeThumbnailPriority;
  onThumbnailShown?: (cached: boolean) => void;
}) {
  const [thumbnailError, setThumbnailError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const color = colorLabel ? BRIDGE_COLOR_LABELS[colorLabel] : null;
  const rawColor = rawMark?.colorLabel ? BRIDGE_COLOR_LABELS[rawMark.colorLabel] : null;
  const card = (
    <button
      type="button"
      data-bridge-photo-id={photo.id}
      data-nested={photo.relativeDirectory ? "true" : "false"}
      data-selection-source={adobeSelected ? "adobe" : manualSelected ? "manual" : "none"}
      className={`${styles.thumbnailCard} ${selected ? styles.selected : ""} ${adobeSelected ? styles.adobeSelected : ""} ${manualSelected ? styles.manualSelected : ""} ${focused ? styles.focused : ""} ${excluded ? styles.excluded : ""}`}
      aria-label={`${photo.name}${adobeSelected ? ", Adobe 선택" : manualSelected ? ", 직접 선택" : ""}${customerSelected ? ", 고객 선택" : ""}${focused ? ", 현재 포커스" : ""}`}
      aria-pressed={selected}
    >
      <BridgeThumbnail photo={photo} alt={photo.name} priority={thumbnailPriority} attempt={attempt} onFailure={setThumbnailError} onShown={onThumbnailShown} />
      {adobeSelected ? <span className={styles.sourceBadge}>Adobe</span> : null}
      {selected ? <span className={styles.adminSelectionBadge}>내 셀렉</span> : null}
      {customerSelected ? <span className={styles.customerSelectionBadge}>고객{customerRating ? ` ★${customerRating}` : ""}</span> : null}
      {quality && (quality.flags.length || quality.status === "needs_review") ? <span className={styles.aiQualityBadge}><CircleAlert size={11} />{quality.flags.length || "?"}</span> : null}
      <span className={styles.photoName}>{photo.name}</span>
      {photo.relativeDirectory ? <span className={styles.photoPath}>{photo.relativeDirectory}</span> : null}
      {rawMark?.rating ? <span className={styles.rawMarkBadge}>RAW ★{rawMark.rating}</span> : null}
      {rawColor ? <span className={styles.rawColorBadge}><i style={{ background: rawColor.color }} />RAW {rawColor.name}</span> : null}
      {rating ? <span className={styles.rating}><Star size={11} fill="currentColor" />{rating}</span> : null}
      {color ? <span className={styles.colorLabelMark} style={{ background: color.color }} aria-label={`${color.name} 컬러 레이블`} /> : null}
      {excluded ? <span className={styles.rejectMark}>X</span> : null}
    </button>
  );
  if (thumbnailPriority === undefined) return card;
  return <div className={styles.thumbnailCell}>
    {card}
    {thumbnailError ? <button type="button" className={styles.thumbnailRetry} data-bridge-thumb-retry title="썸네일 다시 시도" aria-label={`${photo.name} 썸네일 다시 시도`} onClick={(event) => {
      event.stopPropagation();
      setThumbnailError(undefined);
      setAttempt((value) => value + 1);
    }}><RotateCcw size={15} /></button> : null}
  </div>;
});

export function BridgePreviewImage({
  photo,
  onSize,
  allowRetry = true,
}: {
  photo: BridgeJpgFile;
  onSize?: (size: { width: number; height: number }) => void;
  allowRetry?: boolean;
}) {
  const [result, setResult] = useState<{ id: string; url?: string; failed?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const photoRef = useRef(photo);
  const { id, thumbnailUrl } = photo;
  useEffect(() => { photoRef.current = photo; }, [photo]);
  useEffect(() => {
    if (thumbnailUrl) return;
    let active = true;
    let url: string | undefined;
    void readBridgePhotoFile(photoRef.current).then((file) => {
      if (!active) return;
      url = URL.createObjectURL(file);
      setResult({ id, url });
    }, () => {
      if (active) setResult({ id, failed: true });
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [attempt, id, thumbnailUrl]);
  const url = thumbnailUrl ?? (result?.id === id ? result.url : undefined);
  if (result?.id === id && result.failed) return <span className={styles.previewReadError}>사진을 읽지 못했습니다. 연결을 확인하고 다시 시도해 주세요. {allowRetry ? <button type="button" onClick={() => {
    setResult(undefined);
    setAttempt((value) => value + 1);
  }}>다시 시도</button> : null}</span>;
  return url ? (
    <img
      src={url}
      alt={photo.name}
      draggable={false}
      decoding="async"
      onLoad={onSize ? (event) => onSize({
        width: event.currentTarget.naturalWidth,
        height: event.currentTarget.naturalHeight,
      }) : undefined}
    />
  ) : <LoaderCircle className={styles.spin} size={24} />;
}

type BridgeFullscreenProps = {
  position: number;
  total: number;
  rating: number;
  colorLabel?: BridgeColorLabel;
  canMovePrevious: boolean;
  canMoveNext: boolean;
  onMove: (delta: number) => void;
  onClose: () => void;
};

/** Bridge와 사진프로젝트가 함께 쓰는 전체화면 틀. */
export function BridgeFullscreenFrame({
  name,
  hint,
  position,
  total,
  rating,
  colorLabel,
  canMovePrevious,
  canMoveNext,
  onMove,
  onClose,
  children,
}: BridgeFullscreenProps & { name: string; hint: string; children: ReactNode }) {
  const color = colorLabel ? BRIDGE_COLOR_LABELS[colorLabel] : null;
  return (
    <section className={styles.fullscreenPreview} role="dialog" aria-modal="true" aria-label="사진 전체화면 미리보기">
      <div className={styles.fullscreenStage}>
        {children}
        <button type="button" className={styles.fullscreenClose} onClick={onClose} aria-label="전체화면 닫기">
          <X size={25} strokeWidth={1.8} />
        </button>
        <button type="button" className={`${styles.fullscreenArrow} ${styles.fullscreenArrowLeft}`} onClick={() => onMove(-1)} disabled={!canMovePrevious} aria-label="이전 사진">
          <ChevronLeft size={30} strokeWidth={1.6} />
        </button>
        <button type="button" className={`${styles.fullscreenArrow} ${styles.fullscreenArrowRight}`} onClick={() => onMove(1)} disabled={!canMoveNext} aria-label="다음 사진">
          <ChevronRight size={30} strokeWidth={1.6} />
        </button>
      </div>
      <footer className={styles.fullscreenLabelBar}>
        <div><strong>{name}</strong><span>{position.toLocaleString("ko-KR")} / {total.toLocaleString("ko-KR")}</span></div>
        <div className={styles.fullscreenActiveLabels}>
          {rating ? <span className={styles.fullscreenRating}><Star size={13} fill="currentColor" /> {rating}</span> : null}
          {color ? <span><i style={{ background: color.color }} />{color.name}</span> : null}
          {!rating && !color ? <small>레이블 없음</small> : null}
        </div>
        <p>{hint}</p>
      </footer>
    </section>
  );
}

export function BridgeFullscreenPreview({ photo, ...frame }: BridgeFullscreenProps & { photo: BridgeJpgFile }) {
  return (
    <BridgeFullscreenFrame {...frame} name={photo.name} hint="1–5 별점 · 0 해제 · 6–9 컬러 · ⌥⌘ 숫자만 보기 · ⌥⌘A 전체">
      <BridgePreviewImage photo={photo} />
    </BridgeFullscreenFrame>
  );
}

export function BridgeSelectionReview({
  photos,
  activeId,
  rating,
  colorLabel,
  excluded,
  removedCount,
  onFocus,
  onMove,
  onRemove,
  onRestore,
  onOpenFullscreen,
  onClose,
}: {
  photos: BridgeJpgFile[];
  activeId: string | null;
  rating: number;
  colorLabel?: BridgeColorLabel;
  excluded: boolean;
  removedCount: number;
  onFocus: (id: string) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
  onRestore: () => void;
  onOpenFullscreen: () => void;
  onClose: () => void;
}) {
  const layout = bridgeReviewLayout(photos.length);
  const activeIndex = Math.max(0, photos.findIndex((photo) => photo.id === activeId));
  const activePhoto = photos[activeIndex] ?? null;
  const color = colorLabel ? BRIDGE_COLOR_LABELS[colorLabel] : null;
  const deck = bridgeReviewDeckWindow(photos, activePhoto ? activeIndex : -1);

  const photoCard = (photo: BridgeJpgFile, active: boolean) => (
    <button key={photo.id} type="button" className={styles.reviewPhotoCard} data-active={active ? "true" : "false"} onClick={() => onFocus(photo.id)} aria-label={`${photo.name}${active ? ", 현재 사진" : ""}`}>
      <BridgePreviewImage photo={photo} />
      <span><strong>{photo.name}</strong>{active ? <small>현재 사진</small> : null}</span>
    </button>
  );

  return (
    <section className={styles.selectionReview} role="dialog" aria-label="선택 사진 리뷰">
      <header className={styles.reviewHeader}>
        <div><strong>선택 사진 리뷰</strong><span>{photos.length.toLocaleString("ko-KR")}장 · {layout === "deck" ? "로테이션" : layout === "grid" ? "비교 보기" : "한 장 보기"}</span></div>
        <button type="button" onClick={onClose} aria-label="리뷰 나가기"><small>ESC Bridge로</small><X size={17} /></button>
      </header>
      <div className={styles.reviewStage} data-layout={layout}>
        {!photos.length ? <div className={styles.reviewEmpty}><Images size={34} /><strong>모든 사진을 선택 해제했습니다.</strong><span>↑ 키로 마지막 사진을 다시 선택할 수 있어요.</span></div> : null}
        {layout === "single" && activePhoto ? photoCard(activePhoto, true) : null}
        {layout === "grid" ? <div className={styles.reviewGrid}>{photos.map((photo) => photoCard(photo, photo.id === activePhoto?.id))}</div> : null}
        {layout === "deck" ? <div className={styles.reviewDeck}>{deck.map(({ item, offset }) => {
          const active = offset === 0;
          return <button key={item.id} type="button" className={styles.reviewDeckCard} data-offset={offset} data-active={active ? "true" : "false"} onClick={() => onFocus(item.id)} aria-label={`${item.name}${active ? ", 현재 사진" : ""}`}>{active ? <BridgePreviewImage photo={item} allowRetry={false} /> : <BridgeThumbnail photo={item} alt={item.name} eager />}<span>{item.name}</span></button>;
        })}</div> : null}
      </div>
      <footer className={styles.reviewFooter}>
        <div className={styles.reviewCurrent}><strong>{activePhoto?.name ?? "선택 사진 없음"}</strong><span>{activePhoto ? `${activeIndex + 1} / ${photos.length}` : "↑ 복원 가능"}</span>{rating ? <b><Star size={12} fill="currentColor" /> {rating}</b> : null}{color ? <b><i style={{ background: color.color }} />{color.name}</b> : null}{excluded ? <b className={styles.reviewExcluded}>X 제외</b> : null}</div>
        <div className={styles.reviewControls}>
          <button type="button" disabled={!photos.length} onClick={() => onMove(-1)} aria-label="이전 사진"><ChevronLeft size={18} /></button>
          <button type="button" disabled={!photos.length} onClick={onRemove}><ArrowDown size={17} /> 선택 해제</button>
          <button type="button" disabled={!removedCount} onClick={onRestore}><ArrowUp size={17} /> 다시 선택</button>
          <button type="button" disabled={!activePhoto} onClick={onOpenFullscreen}><Maximize2 size={16} /> 크게 보기</button>
          <button type="button" disabled={!photos.length} onClick={() => onMove(1)} aria-label="다음 사진"><ChevronRight size={18} /></button>
        </div>
        <p>←→ 이동 · ↓ 해제 · ↑ 복원 · Space 크게 보기 · 1–5 별점 · 0 해제 · 6–9 컬러 · X 제외 · ESC 나가기</p>
      </footer>
    </section>
  );
}

export function PlainFileCard({
  file,
  active,
  mark,
  onClick,
}: {
  file: BridgeRawFile;
  active: boolean;
  mark?: AdobeBridgeMark;
  onClick: () => void;
}) {
  const color = mark?.colorLabel ? BRIDGE_COLOR_LABELS[mark.colorLabel] : null;
  return (
    <button type="button" className={styles.plainFileCard} data-bridge-plain-file-id={file.id} data-active={active} onClick={onClick}>
      <File size={30} strokeWidth={1.5} aria-hidden="true" />
      <span>{file.extension}</span>
      <strong title={file.name}>{file.name}</strong>
      <small>{formatBytes(file.size)}</small>
      {mark?.rating ? <em><Star size={11} fill="currentColor" />RAW ★{mark.rating}</em> : null}
      {color ? <em><i style={{ background: color.color }} />RAW {color.name}</em> : null}
    </button>
  );
}
