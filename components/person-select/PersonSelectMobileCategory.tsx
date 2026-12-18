"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ChevronLeft, ChevronRight, X } from "lucide-react";
import { buildClassicChoiceSelectionPatches } from "@/lib/person-select/classicChoicePatches";
import {
  formatPersonSelectWon as won,
  personSelectExtraCount as extraCount,
} from "./personSelectPublicModel";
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

export function PersonSelectMobileCategory({ slug, categoryKey }: { slug: string; categoryKey: string }) {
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

  if (meLoading || loading) return <main className={styles.darkPage}><div className={styles.done}>사진을 불러오는 중이에요</div></main>;
  if (!me || !category) return <main className={styles.darkPage}><div className={styles.done}>{error || "항목을 찾을 수 없어요."}</div></main>;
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
    sync.enqueue([{ imageId, selected: false }]);
  }

  const hasFolders = filter === "all" && folders?.manifest.folders.some((folder) => folder.parentPath === folders.current);
  const preview = images[previewIndex];
  const count = visibleChoices.length;
  const extra = extraCount(visibleCategory);
  const dockText = handoff.error || message || (extra && me.event.extra_price
    ? `${count}장 선택 · 추가 보정 ${extra}장 ${won(extra * me.event.extra_price)}`
    : handoff.note || `${count}장 선택${category.max > category.need ? ` · 최대 ${category.max}장` : ""}`);
  const finishButton = <button type="button" className={styles.mintButton}
    disabled={locked || !handoff.canFinish} onClick={() => void handoff.finish()}>
    {handoff.busy ? "저장 중…" : handoff.nextLabel}
  </button>;

  return <main className={styles.darkPage}>
    <header className={styles.darkTop}><button disabled={handoff.busy} onClick={() => { void sync.flushNow().then((saved) => { if (saved) router.push(`/pick/${slug}/home`); }); }} aria-label="뒤로"><ArrowLeft /></button><strong>{category.label}</strong><span>{category.image_count}장</span></header>
    <div className={styles.subtabs}><button className={`${styles.subtab} ${filter === "all" ? styles.subtabActive : ""}`} onClick={() => { if (filter === "all") folders?.onOpen(""); setFilter("all"); }}>{folders ? "원본 폴더" : "전체"} {category.image_count}</button><button className={`${styles.subtab} ${filter === "selected" ? styles.subtabActive : ""}`} onClick={() => setFilter("selected")}>고른 사진 {count} / {category.need}{category.max > category.need ? `+` : ""}</button></div>
    {filter === "all" && folders && <OriginalFolders {...folders} />}
    {images.length === 0 && !hasFolders ? <div className={styles.done}>{pageError || (filter === "selected" ? "아직 고른 사진이 없어요." : "이 폴더에 사진이 없습니다.")}</div> : <div className={styles.photoGrid}>{tiles}{filter === "all" ? <div ref={photoGridEndRef} className={styles.photoLoadSentinel}>{loadingMore ? "사진을 더 불러오는 중…" : pageError ? <button type="button" onClick={() => void loadMore()}>{pageError} · 다시 시도</button> : hasMore ? <button type="button" onClick={() => void loadMore()}>사진 더 보기</button> : null}</div> : null}</div>}
    <div className={styles.darkDock}><p role="status">{selectionSyncStatus(sync)} · {dockText}</p>{finishButton}</div>
    {preview ? <div className={styles.lightbox}>
      <div className={styles.lightboxTop}><button className={styles.iconButton} onClick={() => setPreviewId(null)} aria-label="뒤로"><ArrowLeft /></button><strong>{previewIndex + 1} / {images.length}</strong><button className={styles.iconButton} onClick={() => setPreviewId(null)} aria-label="닫기"><X size={20} strokeWidth={2} /></button></div>
      <div className={styles.preview}>
        <MobilePhotoPreview images={images} index={previewIndex} ensurePreviews={ensurePreviews} />
        <div className={styles.previewNav}>
          <button type="button" aria-label="이전 사진" className={styles.iconButton} disabled={previewIndex === 0}
            onClick={() => setPreviewId(images[previewIndex - 1].id)}><ChevronLeft /></button>
          <button type="button" aria-label="다음 사진" className={styles.iconButton} disabled={previewIndex === images.length - 1}
            onClick={() => setPreviewId(images[previewIndex + 1].id)}><ChevronRight /></button>
        </div>
      </div>
      <div>
        {previewIndex === images.length - 1 && hasMore && filter === "all" && (pageError
          ? <button className={styles.secondary} onClick={() => void loadMore()}>다음 사진 다시 불러오기</button>
          : <p role="status" className={styles.pickError}>다음 사진을 불러오는 중…</p>)}
        {handoff.error || message ? <p className={styles.pickError} role="alert">{handoff.error || message}</p> : null}
        <div className={styles.lightboxActions}>
          {displayedIds.has(preview.id)
            ? <button className={styles.secondary} disabled={locked} onClick={() => clearChoice(preview.id)}>선택 해제 ({count}/{category.need})</button>
            : <button className={handoff.canFinish ? styles.secondary : styles.mintButton} disabled={locked} onClick={() => choose(preview.id)}>이 사진 고르기 ({count}/{category.need})</button>}
          {handoff.canFinish ? finishButton : <button className={styles.secondary} disabled={handoff.busy} onClick={() => setPreviewId(null)}>목록으로</button>}
        </div>
      </div>
    </div> : null}
  </main>;
}
