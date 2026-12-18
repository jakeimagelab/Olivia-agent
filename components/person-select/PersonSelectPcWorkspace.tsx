"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, ShoppingBag } from "lucide-react";
import { OriginalFolders } from "./OriginalFolders";
import { PersonSelectFilmstripImages } from "./PersonSelectFilmstripImages";
import { PersonSelectOfferNotice } from "./PersonSelectOfferNotice";
import type { PersonSelectChoice, PersonSelectImageData } from "./usePersonChoiceSync";
import { usePersonSelectHandoff } from "./usePersonSelectHandoff";
import { usePersonSelectImages } from "./usePersonSelectImages";
import { usePersonSelectPcNavigation } from "./usePersonSelectPcNavigation";
import { usePersonSelectPcChoices } from "./usePersonSelectPcChoices";
import {
  PERSON_SELECT_FIRST_PHOTO_TIMER_KEY,
  formatPersonSelectWon,
  shortPersonSelectFileName,
  type PersonSelectMeData,
} from "./personSelectPublicModel";
import { personSelectionSyncStatus } from "./usePersonSelectPublicData";
import styles from "./PersonSelectPublic.module.css";
import chosenStyles from "./PcChosenPhotos.module.css";

export function PersonSelectPcWorkspace({ slug, me, activeKey, pendingSyncCount, onNextCategory, onChoicesChange }: {
  slug: string;
  me: PersonSelectMeData;
  activeKey: string;
  pendingSyncCount: number;
  onNextCategory: (key: string) => void;
  onChoicesChange: (key: string, choices: PersonSelectChoice[]) => void;
}) {
  const categories = me.categories
    .filter((item) => item.image_count > 0)
    .filter((item) => item.key !== "homeroom" || Boolean(me.person.group_label));
  const active = categories.find((item) => item.key === activeKey) ?? categories[0];
  const seedImages = useMemo<PersonSelectImageData[]>(() => (active?.choices ?? []).map((choice) => ({
    id: choice.image_id,
    original_file_name: choice.original_file_name,
    thumb_url: choice.thumb_url ?? "",
    preview_url: "",
    width: null,
    height: null,
  })), [active?.choices]);
  const { images, allImages, folders, loading, pageError, hasMore, loadMore, ensurePreviews } = usePersonSelectImages(slug, active?.key ?? "profile", seedImages);
  const [previewId, setPreviewId] = useState("");
  const firstPhotoMeasured = useRef(false);
  const need = active?.need ?? 0;
  const limit = Math.max(1, active?.max || active?.pick || 1);
  const {
    sync,
    displayedChoices: chosen,
    chosenIds,
    choiceByImageId,
    full,
    chooseImage,
    clearChoice,
  } = usePersonSelectPcChoices({
    slug,
    active,
    images: allImages,
    limit,
    locked: me.event.locked,
  });
  const categoryKey = active?.key ?? "";
  useEffect(() => {
    if (categoryKey) onChoicesChange(categoryKey, sync.confirmedChoices);
  }, [categoryKey, onChoicesChange, sync.confirmedChoices]);

  const handoff = usePersonSelectHandoff({ slug, me, categoryKey, sync, onNextCategory });
  const locked = me.event.locked || handoff.busy;
  const imageById = useMemo(() => new Map(images.map((image) => [image.id, image])), [images]);
  const imageIndexById = useMemo(() => new Map(images.map((image, index) => [image.id, index])), [images]);

  useEffect(() => {
    setPreviewId((current) => imageById.has(current) ? current : (images[0]?.id ?? ""));
  }, [active?.choices, activeKey, imageById, images]);

  const preview = imageById.get(previewId) ?? images[0];
  const previewIndex = preview ? imageIndexById.get(preview.id) ?? -1 : -1;
  const previewChoice = preview ? choiceByImageId.get(preview.id) ?? null : null;

  const selectImage = useCallback((imageId: string) => {
    if (!locked) chooseImage(imageId);
  }, [chooseImage, locked]);

  const {
    filmstripRef,
    activeThumbRef,
    scrollFilmstrip,
    loadMoreNearFilmstripEnd,
  } = usePersonSelectPcNavigation({
    images,
    previewId,
    preview,
    previewIndex,
    chosenIds,
    full,
    locked,
    hasMore,
    loadMore,
    ensurePreviews,
    setPreviewId,
    selectImage,
    clearImage: clearChoice,
  });
  const selectPreview = useCallback((imageId: string) => setPreviewId(imageId), []);
  if (!active) return null;

  function measureFirstPhoto() {
    if (firstPhotoMeasured.current) return;
    firstPhotoMeasured.current = true;
    const startedAt = Number(window.sessionStorage.getItem(PERSON_SELECT_FIRST_PHOTO_TIMER_KEY));
    if (!Number.isFinite(startedAt) || startedAt <= 0) return;
    const milliseconds = Date.now() - startedAt;
    window.sessionStorage.removeItem(PERSON_SELECT_FIRST_PHOTO_TIMER_KEY);
    console.info(`[person-select] 로그인 후 첫 사진 표시: ${milliseconds}ms`);
  }

  const status = pendingSyncCount > 0 && !sync.pendingCount
    ? `저장 안 된 변경 ${pendingSyncCount}건`
    : personSelectionSyncStatus(sync);

  return <section className={styles.pcWorkspace}>
    <div className={styles.pcBody}>
      <div className={styles.pcPhotos}>
        <div className={styles.pcPreview} data-folders={Boolean(folders)}>
          {folders && <div className={styles.pcFolderArea} data-empty={!images.length}><OriginalFolders {...folders} /></div>}
          {folders && !images.length && !loading && !pageError && folders.manifest.folders.some((folder) => folder.parentPath === folders.current) ? null : <div className={styles.preview}>
            {preview ? <img src={preview.preview_url || preview.thumb_url} alt={preview.original_file_name} onLoad={measureFirstPhoto} draggable={false} onContextMenu={(event) => event.preventDefault()} /> : <span className={styles.pcPhotoEmpty}>{loading ? "사진을 불러오는 중이에요." : pageError || "이 폴더에 사진이 없습니다."}</span>}
            <div className={styles.pcPreviewInfo}><strong title={preview?.original_file_name}>{preview ? shortPersonSelectFileName(preview.original_file_name) : "사진 없음"}</strong><span>{preview ? `${previewIndex + 1} / ${images.length}` : `0 / ${images.length}`}</span></div>
            <button className={`${styles.pcNavButton} ${styles.pcNavPrevious}`} disabled={previewIndex <= 0} onClick={() => setPreviewId(images[previewIndex - 1]?.id ?? preview?.id ?? "")} aria-label="이전 사진"><ChevronLeft size={20} /></button>
            <button className={`${styles.pcNavButton} ${styles.pcNavNext}`} disabled={previewIndex < 0 || previewIndex >= images.length - 1} onClick={() => setPreviewId(images[previewIndex + 1]?.id ?? preview?.id ?? "")} aria-label="다음 사진"><ChevronRight size={20} /></button>
            {previewChoice
              ? <button className={`${styles.pcSelectButton} ${styles.pcSelectButtonSelected}`} disabled={locked} onClick={() => clearChoice(previewChoice.image_id)} title="선택 해제"><Check size={16} aria-hidden="true" />선택됨</button>
              : <button className={styles.pcSelectButton} disabled={!preview || locked || full} title={full ? `${limit}장까지 고를 수 있어요. 다른 사진을 먼저 빼주세요.` : undefined} onClick={() => preview && selectImage(preview.id)}>{full ? `${limit}장 모두 골랐어요` : `이 사진 고르기${need > 1 && limit === need ? ` (${chosen.length}/${need})` : ""}`}</button>}
          </div>}
        </div>
        <div className={styles.pcFilmstrip}>
          <button className={`${styles.pcFilmstripArrow} ${styles.pcFilmstripPrevious}`} type="button" aria-label="이전 사진 묶음" onClick={() => scrollFilmstrip(-1)}><ChevronLeft size={20} /></button>
          <PersonSelectFilmstripImages
            images={images}
            previewId={preview?.id ?? ""}
            selectedIds={chosenIds}
            pendingImageIds={sync.pendingImageIds}
            activeThumbRef={activeThumbRef}
            filmstripRef={filmstripRef}
            onSelect={selectPreview}
            onScroll={loadMoreNearFilmstripEnd}
          />
          <button className={`${styles.pcFilmstripArrow} ${styles.pcFilmstripNext}`} type="button" aria-label="다음 사진 묶음" onClick={() => scrollFilmstrip(1)}><ChevronRight size={20} /></button>
        </div>
        <p className={styles.pcKeyboardHint}>← → 사진 이동 · 1 선택 · 0 해제 · Space 사진 고르기</p>
      </div>
      <aside className={styles.pcFeedback} onKeyDown={(event) => { if (event.key === " ") event.stopPropagation(); }}>
        <div className={styles.pcFeedbackScroll}>
          <PersonSelectOfferNotice me={me} />
          <p className={styles.eyebrow}>{active.label} · 고른 사진 {chosen.length}장</p>
          {chosen.length ? <ul className={chosenStyles.list} aria-label="고른 사진">
            {chosen.map((item) => {
              const inFolder = imageById.has(item.image_id);
              const photo = <>
                {item.thumb_url ? <img src={item.thumb_url} alt="" decoding="async" draggable={false} onContextMenu={(event) => event.preventDefault()} /> : <span />}
                <strong title={item.original_file_name}>{shortPersonSelectFileName(item.original_file_name)}</strong>
              </>;
              return <li key={item.image_id} className={chosenStyles.row}>
                {inFolder ? <button
                  type="button"
                  className={chosenStyles.photo}
                  aria-current={item.image_id === preview?.id ? "true" : undefined}
                  onClick={() => selectPreview(item.image_id)}
                >{photo}</button> : <div className={chosenStyles.photo}>{photo}</div>}
                <button
                  type="button"
                  className={styles.weak}
                  aria-label={`${item.original_file_name} 선택 해제`}
                  disabled={locked}
                  onClick={() => clearChoice(item.image_id)}
                >해제</button>
              </li>;
            })}
          </ul> : <div className={styles.pcFeedbackEmpty}>왼쪽에서 사진을 고르면 여기에 모여요.</div>}
        </div>
        <div className={styles.pcSubmitArea}>
          {me.event.offers_open === true && ((me.event.offers ?? []).length || me.event.extra_price) ? <a className={styles.pcOrderLink} href={`/pick/${slug}/order`}><ShoppingBag size={15} /><span>추가 주문{me.order?.lines.length ? ` · ${me.order.lines.map((line) => line.label).join(", ")}` : " · 추가 보정·액자·앨범"}</span><strong>{me.order?.total ? formatPersonSelectWon(me.order.total) : "신청하기"}</strong></a> : null}
          <p className={styles.autoSave} role="status">{status}</p>
          {handoff.error ? <p role="alert" className={styles.submitReason}>{handoff.error}</p>
            : handoff.note ? <p className={styles.submitReason}>{handoff.note}</p> : null}
          <button type="button" className={styles.primary} disabled={locked || !handoff.canFinish} onClick={() => void handoff.finish()}>
            {handoff.busy ? "저장 중…" : handoff.nextLabel}
          </button>
        </div>
      </aside>
    </div>
  </section>;
}
