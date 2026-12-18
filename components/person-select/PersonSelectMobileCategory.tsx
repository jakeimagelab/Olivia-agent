"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check, ChevronLeft, ChevronRight, X } from "lucide-react";
import { buildClassicChoiceSelectionPatches } from "@/lib/person-select/classicChoicePatches";
import {
  formatPersonSelectWon as won,
  personSelectExtraCount as extraCount,
} from "./personSelectPublicModel";
import { mobilePhotoStep, mobilePhotoTotal } from "./mobilePhotoNavigation";
import { MobilePhotoPreview } from "./MobilePhotoPreview";
import { isPersonSelectImagePageNearEnd } from "./personSelectImageState";
import { OriginalFolders } from "./OriginalFolders";
import { PersonSelectPhotoTile } from "./PersonSelectPhotoTile";
import { usePersonChoiceSync, type PersonSelectImageData as ImageData } from "./usePersonChoiceSync";
import { usePersonSelectHandoff } from "./usePersonSelectHandoff";
import { usePersonSelectImages } from "./usePersonSelectImages";
import {
  personSelectionSyncStatus as selectionSyncStatus,
  usePersonSelectData as useSelectionData,
} from "./usePersonSelectPublicData";
import styles from "./PersonSelectPublic.module.css";

export function PersonSelectMobileCategory({ slug, categoryKey, initialFolderIndex }: { slug: string; categoryKey: string; initialFolderIndex?: number }) {
  const router = useRouter();
  const { me, loading: meLoading, error } = useSelectionData(slug);
  const category = me?.categories.find((item) => item.key === categoryKey);
  const seedImages = useMemo<ImageData[]>(() => (category?.choices ?? []).map((choice) => ({
    id: choice.image_id,
    original_file_name: choice.original_file_name,
    thumb_url: choice.thumb_url ?? "",
    preview_url: "",
    width: null,
    height: null,
  })), [category?.choices]);
  const { images: folderImages, allImages, folders, loading, loadingMore, pageError, hasMore, loadMore, ensurePreviews } = usePersonSelectImages(slug, categoryKey, seedImages, "both");
  // Resolve the shortcut against this viewer's own tree. Keep names and paths out of the URL.
  const openedShortcut = useRef<string | null>(null);
  useEffect(() => {
    if (!folders || initialFolderIndex === undefined) return;
    const key = `${slug}:${categoryKey}:${initialFolderIndex}`;
    if (openedShortcut.current === key) return;
    openedShortcut.current = key;
    const folder = folders.manifest.folders[initialFolderIndex];
    if (folder?.parentPath === folders.current) folders.onOpen(folder.path);
  }, [folders, slug, categoryKey, initialFolderIndex]);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "selected">("all");
  const [message, setMessage] = useState("");
  const photoGridEndRef = useRef<HTMLDivElement | null>(null);
  const sync = usePersonChoiceSync({
    slug,
    categoryKey,
    initialChoices: category?.choices ?? [],
    images: allImages,
    enabled: Boolean(me && category && !me.event.locked && !me.person.submitted_at),
  });

  const handoff = usePersonSelectHandoff({ slug, me, categoryKey, sync });
  const displayedIds = useMemo(() => new Set(sync.displayedChoices.map((choice) => choice.image_id)), [sync.displayedChoices]);
  const images = useMemo(() => filter === "selected" ? allImages.filter((image) => displayedIds.has(image.id)) : folderImages,
    [allImages, displayedIds, filter, folderImages]);
  const previewIndex = previewId === null ? -1 : images.findIndex((item) => item.id === previewId);
  const previewOpen = previewIndex >= 0 && !loading && !meLoading && !!category;
  const lightboxRef = useRef<HTMLDialogElement>(null);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const dialog = lightboxRef.current;
    if (!previewOpen || !dialog) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.showModal();
    return () => {
      dialog.close();
      document.body.style.overflow = overflow;
    };
  }, [previewOpen]);
  const canLoad = filter === "all" && hasMore && !loading && !loadingMore && !pageError;
  useEffect(() => {
    if (canLoad && isPersonSelectImagePageNearEnd(previewIndex, images.length)) void loadMore();
  }, [canLoad, images.length, loadMore, previewIndex]);

  useEffect(() => {
    const node = photoGridEndRef.current;
    if (!node || !canLoad || previewIndex >= 0 || typeof IntersectionObserver === "undefined") return;
    // Start the next page before the browser reaches its lazy thumbnail loading window.
    const margin = Math.max(1800, Math.round(window.innerHeight * 2.5));
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void loadMore();
    }, { rootMargin: `0px 0px ${margin}px 0px` });
    observer.observe(node);
    return () => observer.disconnect();
  }, [canLoad, loadMore, previewIndex, images.length]);

  const selectionOrderById = useMemo(() => new Map(sync.displayedChoices.map((choice, index) => [choice.image_id, index + 1])), [sync.displayedChoices]);
  const tiles = useMemo(() => images.map((image, index) => <PersonSelectPhotoTile key={image.id}
    image={image} selected={displayedIds.has(image.id)} selectionOrder={selectionOrderById.get(image.id)}
    pending={sync.pendingImageIds.has(image.id)} onOpen={setPreviewId} eager={index < 9} />),
  [displayedIds, images, selectionOrderById, sync.pendingImageIds]);

  if (meLoading || loading) return <main className={`${styles.darkPage} ${styles.browsing}`}><div className={styles.done}>사진을 불러오는 중이에요</div></main>;
  if (!me || !category) return <main className={`${styles.darkPage} ${styles.browsing}`}><div className={styles.done}>{error || "항목을 찾을 수 없어요."}</div></main>;
  const locked = me.event.locked || !!me.person.submitted_at || handoff.busy;
  const currentCategory = category;
  const visibleChoices = sync.displayedChoices;
  const visibleCategory = { ...currentCategory, choices: visibleChoices };

  function choose(imageId: string) {
    if (locked) return;
    setMessage("");
    const limit = Math.max(1, currentCategory.max || currentCategory.pick || 1);
    const { patches, limitReached } = buildClassicChoiceSelectionPatches({
      imageId,
      selectedIds: displayedIds,
      limit,
    });
    if (limitReached) { setMessage(`${limit}장까지 고를 수 있어요.`); return; }
    sync.enqueue(patches);
  }

  function clearChoice(imageId: string) {
    if (locked) return;
    setMessage("");
    if (filter === "selected") setPreviewId(null);
    sync.enqueue([{ imageId, selected: false }]);
  }

  const hasFolders = filter === "all" && folders?.manifest.folders.some((folder) => folder.parentPath === folders.current);
  const preview = images[previewIndex];
  const previewTotal = filter === "selected" || !hasMore ? images.length
    : mobilePhotoTotal(images.length, category.image_count, folders);
  const previewFolder = filter === "selected" ? "고른 사진"
    : folders?.current === "" ? "원본 폴더" : folders?.current?.split("/").at(-1) || category.label;
  const count = visibleChoices.length;
  function movePreview(step: number) {
    const target = images[previewIndex + step];
    if (!step || !target || handoff.busy) return;
    setMessage("");
    setPreviewId(target.id);
  }
  const extra = extraCount(visibleCategory);
  const selectionCount = extra > 0 ? `${count}장 · 기본 ${category.need}장` : `${count} / ${category.need}${category.max > category.need ? "+" : ""}`;
  const dockText = handoff.error || message || (extra && me.event.extra_price
    ? `${count}장 선택 · 추가 보정 ${extra}장 ${won(extra * me.event.extra_price)}`
    : handoff.note || `${count}장 선택${category.max > category.need ? ` · 최대 ${category.max}장` : ""}`);
  const finishButton = <button type="button" className={styles.mintButton}
    disabled={locked || !handoff.canFinish} onClick={() => void handoff.finish()}>
    {handoff.busy ? "저장 중…" : handoff.nextLabel}
  </button>;

  const browsing = !images.length;
  const browseFromDock = !handoff.canFinish && browsing && (hasFolders || filter === "selected");
  return <main className={`${styles.darkPage} ${browsing ? styles.browsing : ""}`}>
    <header className={styles.darkTop}>
      <button type="button" disabled={handoff.busy} onClick={() => {
        void sync.flushNow().then((saved) => { if (saved) router.push(`/pick/${slug}/home`); });
      }} aria-label="뒤로"><ArrowLeft size={20} /></button>
      <strong>{category.label}</strong>
      <span>전체 {category.image_count.toLocaleString("ko-KR")}장</span>
    </header>
    <div className={styles.subtabs}>
      <button type="button" aria-pressed={filter === "all"} className={filter === "all" ? styles.subtabActive : undefined}
        onClick={() => { if (filter === "all") folders?.onOpen(""); setFilter("all"); window.scrollTo(0, 0); }}>
        {folders ? "원본 폴더" : "전체 사진"}
      </button>
      <button type="button" aria-pressed={filter === "selected"} className={filter === "selected" ? styles.subtabActive : undefined}
        onClick={() => { setFilter("selected"); window.scrollTo(0, 0); }}>
        고른 사진 <span>{selectionCount}</span>
      </button>
    </div>
    {filter === "all" && folders && <OriginalFolders {...folders} mobile showAll={!browseFromDock} />}
    {images.length === 0 && !hasFolders ? <div className={styles.done}>{pageError || (filter === "selected" ? "아직 고른 사진이 없어요." : "이 폴더에 사진이 없습니다.")}</div> : <div className={styles.photoGrid}>{tiles}{filter === "all" ? <div ref={photoGridEndRef} className={styles.photoLoadSentinel}>{loadingMore ? "사진을 더 불러오는 중…" : pageError ? <button type="button" onClick={() => void loadMore()}>{pageError} · 다시 시도</button> : hasMore ? <button type="button" onClick={() => void loadMore()}>사진 더 보기</button> : null}</div> : null}</div>}
    <div className={styles.darkDock}>
      <p role="status">{selectionSyncStatus(sync)} · {dockText}</p>
      {browseFromDock
        ? <button type="button" className={styles.browseButton} onClick={() => {
          if (filter === "selected") setFilter("all");
          else folders?.onOpen(undefined);
          window.scrollTo(0, 0);
        }}>{filter === "selected" ? "원본으로 돌아가기" : "전체 사진 보기"}</button>
        : finishButton}
    </div>
    {preview && <dialog ref={lightboxRef} className={styles.lightbox} aria-label="사진 크게 보기"
      onCancel={(event) => { event.preventDefault(); setPreviewId(null); }}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") movePreview(-1);
        if (event.key === "ArrowRight") movePreview(1);
      }}>
      <div className={styles.lightboxTop}>
        <div><strong>{previewFolder}</strong><span>{preview.original_file_name}</span></div>
        <span aria-live="polite" aria-atomic="true">{previewIndex + 1} / {previewTotal}</span>
        <button type="button" className={styles.iconButton} onClick={() => setPreviewId(null)} aria-label="닫기"><X size={21} /></button>
      </div>
      <div className={styles.preview}
        onTouchStart={(event) => {
          const first = event.touches[0];
          swipeStart.current = event.touches.length === 1 && (window.visualViewport?.scale ?? 1) <= 1
            ? { x: first.clientX, y: first.clientY } : null;
        }}
        onTouchCancel={() => { swipeStart.current = null; }}
        onTouchEnd={(event) => {
          const start = swipeStart.current;
          swipeStart.current = null;
          if (!start || event.touches.length || (window.visualViewport?.scale ?? 1) > 1) return;
          const end = event.changedTouches[0];
          movePreview(mobilePhotoStep(end.clientX - start.x, end.clientY - start.y));
        }}>
        <MobilePhotoPreview images={images} index={previewIndex} ensurePreviews={ensurePreviews} />
      </div>
      <div className={styles.previewControls}>
        {previewIndex === images.length - 1 && hasMore && filter === "all" && (pageError
          ? <button className={styles.secondary} onClick={() => void loadMore()}>다음 사진 다시 불러오기</button>
          : <p role="status" className={styles.pickError}>다음 사진을 불러오는 중…</p>)}
        {handoff.error || message ? <p className={styles.pickError} role="alert">{handoff.error || message}</p>
          : <p className={styles.previewCount}>{displayedIds.has(preview.id) && <Check size={15} />}고른 사진 {selectionCount}
            {extra > 0 && me.event.extra_price ? " · 추가 보정 " + won(extra * me.event.extra_price) : null}</p>}
        <div className={styles.lightboxActions}>
          <button type="button" aria-label="이전 사진" className={styles.iconButton} disabled={handoff.busy || previewIndex === 0}
            onClick={() => movePreview(-1)}><ChevronLeft /></button>
          {displayedIds.has(preview.id)
            ? <button className={styles.secondary} disabled={locked} onClick={() => clearChoice(preview.id)}>선택 해제</button>
            : <button className={handoff.canFinish ? styles.secondary : styles.mintButton} disabled={locked} onClick={() => choose(preview.id)}>이 사진 고르기</button>}
          {handoff.canFinish && finishButton}
          <button type="button" aria-label="다음 사진" className={styles.iconButton} disabled={handoff.busy || previewIndex === images.length - 1}
            onClick={() => movePreview(1)}><ChevronRight /></button>
        </div>
      </div>
    </dialog>}
  </main>;
}
