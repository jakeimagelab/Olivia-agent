"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type SyntheticEvent } from "react";
import { Check, ChevronLeft, ChevronRight, Download, Mail, RefreshCw, Search, X } from "lucide-react";
import { ApiResponseError, readApiResponse } from "@/lib/http/apiResponse";
import { KIOSK_API, kioskGridSettings, kioskJpegFileName, kioskMediaUrl, type KioskFeatures, type KioskGridSettings, type KioskPhoto, type KioskProject } from "@/lib/photo-share/kiosk/types";
import KioskFieldControls, { KioskConnectionDot, KioskViewportControls, useKioskFullscreen, useKioskTouchControls, useScreenWakeLock } from "./KioskFieldControls";
import KioskFinalePlayback, { type FinaleSource } from "./KioskFinalePlayback";
import KioskPhotoZoom from "./KioskPhotoZoom";
import KioskStandby, { type KioskOrientation } from "./KioskStandby";
import { useKioskPresentationCommand } from "./useKioskPresentationCommand";
import css from "./KioskScreen.module.css";

const POLL_MS = 10_000;
const IDLE_MS = 60_000;
const SUCCESS_MS = 3_000;
const noPhotos: readonly KioskPhoto[] = [];
const phoneViewport = "(max-width: 700px), (max-width: 1024px) and (max-height: 540px)";

function subscribePhoneViewport(update: () => void) {
  const media = window.matchMedia(phoneViewport);
  media.addEventListener("change", update);
  return () => media.removeEventListener("change", update);
}

const isPhoneViewport = () => window.matchMedia(phoneViewport).matches;
const unknownViewport = () => null;

export function ResponsiveKioskScreen({ project }: { project: KioskProject }) {
  const phone = useSyncExternalStore<boolean | null>(subscribePhoneViewport, isPhoneViewport, unknownViewport);
  if (phone === null) return <main className={css.opening} aria-busy="true"><h1>{project.event_name}</h1></main>;
  return <KioskScreen key={phone ? "phone" : "kiosk"} project={project} phone={phone} />;
}

type SearchQuery = { name: string };
type RequestDraft = { id: string; name: string; photos: KioskPhoto[] };
type PhotoList = { query: SearchQuery; photos: KioskPhoto[] };
type PhotoError = { query: SearchQuery; validationMessage?: string };
type KioskPresentation = Pick<KioskProject,
  "event_name" | "logo_asset_id" | "grid_mode_enabled" | "grid_slogan" | "grid_background_asset_id" | "grid_landscape_background_asset_id"
> & KioskGridSettings;

function buttonInk(color: string) {
  const [red, green, blue] = [1, 3, 5].map((start) => {
    const channel = parseInt(color.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue >= 0.179 ? "#000000" : "#ffffff";
}

function MailButton({ onClick }: { onClick: () => void }) {
  return <button type="button" className={css.brandButton} onClick={onClick}><Mail size={19} /> 메일요청</button>;
}

function setTileZoom({ currentTarget: image }: SyntheticEvent<HTMLImageElement>) {
  const tileRatio = 2 / 3;
  const imageRatio = image.naturalWidth / image.naturalHeight;
  // Fill the tile when doing so trims only a small amount from the sides.
  image.toggleAttribute("data-tile-zoom", imageRatio >= tileRatio && tileRatio / imageRatio >= 0.9);
}

export default function KioskScreen({ project, screen = false, phone = false }: { project: KioskProject; screen?: boolean; phone?: boolean }) {
  useScreenWakeLock(!phone);
  useKioskTouchControls(!phone);
  const showEventFooter = project.slug === "ihcf-2026";
  const [input, setInput] = useState("");
  const [query, setQuery] = useState<SearchQuery>({ name: "" });
  const [list, setList] = useState<PhotoList | null>(null);
  const [allPhotos, setAllPhotos] = useState<KioskPhoto[] | null>(null);
  const [features, setFeatures] = useState<KioskFeatures>(() => ({
    search_enabled: project.search_enabled !== false,
    mail_request_enabled: project.mail_request_enabled !== false,
  }));
  const [presentation, setPresentation] = useState<KioskPresentation>(() => ({
    ...kioskGridSettings(project),
    event_name: project.event_name,
    logo_asset_id: project.logo_asset_id,
    grid_mode_enabled: project.grid_mode_enabled,
    grid_slogan: project.grid_slogan,
    grid_background_asset_id: project.grid_background_asset_id,
    grid_landscape_background_asset_id: project.grid_landscape_background_asset_id,
  }));
  const [localFinale, setLocalFinale] = useState<FinaleSource | null>(null);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [standbyPhotoId, setStandbyPhotoId] = useState<string | null>(null);
  const [orientation, setOrientation] = useState<KioskOrientation>("auto");
  const fullscreen = useKioskFullscreen();
  const gridMode = presentation.grid_mode_enabled === true;
  const lightStandby = presentation.grid_theme === "light";
  const presentationScreen = screen && gridMode;
  const command = useKioskPresentationCommand(presentationScreen ? project.slug : null);
  const remoteFinale = command?.mode === "finale";
  const finale = remoteFinale ? { ...presentation, photos: allPhotos ?? noPhotos } : localFinale;
  const finaleActive = finale !== null;
  const standbyActive = !phone && gridMode && (lightStandby || !galleryOpen) && !finaleActive;
  const standbyPhoto = standbyActive && !presentationScreen && presentation.photo_enlarge_enabled
    ? allPhotos?.find((photo) => photo.id === standbyPhotoId) : undefined;
  const mailEnabled = features.mail_request_enabled && !gridMode;
  const [listError, setListError] = useState<PhotoError | null>(null);
  const [failedPolls, setFailedPolls] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const [refreshedKey, setRefreshedKey] = useState(0);
  const refreshing = refreshKey !== refreshedKey;
  const [viewer, setViewer] = useState<KioskPhoto | null>(null);
  const [draft, setDraft] = useState<RequestDraft | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [success, setSuccess] = useState(false);
  const modal = useRef<HTMLDialogElement>(null);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const submitController = useRef<AbortController | null>(null);
  const api = KIOSK_API + "/public/" + project.slug;
  const currentPhotos = list?.query === query ? list.photos : query.name ? null : allPhotos;
  const photos = currentPhotos ?? [];
  const viewerIndex = viewer ? photos.findIndex((photo) => photo.id === viewer.id) : -1;
  const canOpenPhoto = !phone || !gridMode || presentation.photo_enlarge_enabled;
  const viewerPhoto = canOpenPhoto ? photos[viewerIndex] ?? (phone ? null : viewer) : null;
  const error = listError?.query === query ? listError : null;
  const loading = currentPhotos === null && !error;
  const disconnected = failedPolls >= 2;
  const hasDialog = !finaleActive && !standbyActive && Boolean(viewerPhoto || (mailEnabled && draft) || success);

  const closeStandbyPhoto = useCallback(() => setStandbyPhotoId(null), []);
  const openStandbyPhoto = useCallback((photo: KioskPhoto) => setStandbyPhotoId(photo.id), []);

  const close = useCallback(() => {
    submitController.current?.abort();
    submitController.current = null;
    setSubmitting(false);
    setDraft(null);
    setSubmitError("");
    setViewer(null);
    setStandbyPhotoId(null);
    setSuccess(false);
  }, []);

  const reset = useCallback(() => {
    close();
    setInput("");
    setQuery({ name: "" });
    window.scrollTo(0, 0);
  }, [close]);

  const refreshPhotos = useCallback(() => setRefreshKey((key) => key + 1), []);

  const returnToStandby = useCallback(() => {
    reset();
    setGalleryOpen(false);
    setLocalFinale(null);
  }, [reset]);

  function playFinale() {
    void fullscreen.enter();
    close();
    setLocalFinale({ ...presentation, photos: allPhotos ?? noPhotos });
  }

  useEffect(() => {
    if (phone || standbyActive || finaleActive || presentationScreen) return;
    let timer: ReturnType<typeof setTimeout>;
    const events = ["pointerdown", "keydown", "input", "touchstart", "scroll"] as const;
    const refreshTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(gridMode ? returnToStandby : reset, IDLE_MS);
    };
    refreshTimer();
    for (const event of events) document.addEventListener(event, refreshTimer, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      for (const event of events) document.removeEventListener(event, refreshTimer, true);
      submitController.current?.abort();
    };
  }, [phone, finaleActive, gridMode, presentationScreen, reset, returnToStandby, standbyActive]);

  useEffect(() => {
    if (!success) return;
    const timer = setTimeout(reset, SUCCESS_MS);
    return () => clearTimeout(timer);
  }, [success, reset]);

  useEffect(() => {
    if (draft && !mailEnabled) close();
  }, [close, draft, mailEnabled]);

  useEffect(() => {
    const dialog = modal.current;
    if (!dialog) return;
    if (hasDialog && !dialog.open) dialog.showModal();
    if (!hasDialog && dialog.open) dialog.close();
  }, [hasDialog]);

  useEffect(() => {
    if (finaleActive) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const search = query.name ? "?" + new URLSearchParams({ name: query.name }) : "";
    function updateFeatures(values: Partial<KioskFeatures>) {
      setFeatures((previous) => ({
        search_enabled: values.search_enabled ?? previous.search_enabled,
        mail_request_enabled: values.mail_request_enabled ?? previous.mail_request_enabled,
      }));
    }
    async function fetchPhotos() {
      try {
        const response = await fetch(api + search, { signal: controller.signal, cache: "no-store" });
        if (query.name && response.status === 400) {
          const blocked = await response.clone().json().catch(() => null) as Partial<KioskFeatures> | null;
          if (controller.signal.aborted) return;
          if (blocked?.search_enabled === false) {
            updateFeatures(blocked);
            setFailedPolls(0);
            setListError(null);
            setInput("");
            setQuery({ name: "" });
            return;
          }
        }
        const result = await readApiResponse<{ photos: KioskPhoto[] } & KioskFeatures & Partial<KioskPresentation>>(
          response, "키오스크 사진",
        );
        if (controller.signal.aborted) return;
        updateFeatures(result);
        if (result.grid_mode_enabled !== undefined) {
          setPresentation((previous) => ({
            ...kioskGridSettings(result, previous),
            event_name: result.event_name ?? previous.event_name,
            logo_asset_id: result.logo_asset_id === undefined ? previous.logo_asset_id : result.logo_asset_id,
            grid_mode_enabled: result.grid_mode_enabled,
            grid_slogan: result.grid_slogan ?? previous.grid_slogan,
            grid_background_asset_id: result.grid_background_asset_id === undefined
              ? previous.grid_background_asset_id
              : result.grid_background_asset_id,
            grid_landscape_background_asset_id: result.grid_landscape_background_asset_id === undefined
              ? previous.grid_landscape_background_asset_id
              : result.grid_landscape_background_asset_id,
          }));
          if (!result.grid_mode_enabled || result.grid_theme === "light") setGalleryOpen(false);
          if (!result.grid_mode_enabled || result.photo_enlarge_enabled === false) setStandbyPhotoId(null);
        }
        setFailedPolls(0);
        setList({ photos: result.photos, query });
        if (phone) setViewer((open) => {
          if (!open || (result.grid_mode_enabled && result.photo_enlarge_enabled === false)) return null;
          return result.photos.some((photo) => photo.id === open.id) ? open : null;
        });
        if (!query.name) {
          setAllPhotos(result.photos);
          setStandbyPhotoId((id) => id && result.photos.some((photo) => photo.id === id) ? id : null);
        }
        setListError(null);
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (query.name && cause instanceof ApiResponseError && cause.status === 400) {
          setFailedPolls(0);
          setListError({ query, validationMessage: cause.message });
        } else {
          setFailedPolls((count) => Math.min(2, count + 1));
          setListError({ query });
        }
      } finally {
        if (!controller.signal.aborted) {
          setRefreshedKey(refreshKey);
          timer = setTimeout(fetchPhotos, POLL_MS);
        }
      }
    }
    void fetchPhotos();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, finaleActive, phone, query, refreshKey]);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (features.search_enabled) setQuery({ name: input.trim() });
  }

  function changeSearch(value: string) {
    setInput(value);
    if (!value.trim() && query.name) setQuery({ name: "" });
  }

  function requestPhotos(selectedPhotos: KioskPhoto[]) {
    if (!mailEnabled) return;
    setDraft({ id: crypto.randomUUID(), name: query.name, photos: [...selectedPhotos] });
    setSubmitError("");
    setViewer(null);
  }

  function movePhoto(direction: -1 | 1) {
    const neighbor = viewerIndex >= 0 ? photos[viewerIndex + direction] : undefined;
    if (neighbor) setViewer(neighbor);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!mailEnabled || !draft || submitController.current) return;
    const form = new FormData(event.currentTarget);
    const controller = new AbortController();
    submitController.current = controller;
    setSubmitting(true);
    setSubmitError("");
    try {
      const response = await fetch(api, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({
          name: form.get("name"), organization: form.get("organization"),
          phone: form.get("phone"), email: form.get("email"),
          photoIds: draft.photos.map((photo) => photo.id), requestId: draft.id,
        }),
      });
      await readApiResponse(response, "메일요청");
      if (controller.signal.aborted) return;
      setDraft(null);
      setSuccess(true);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setSubmitError(cause instanceof Error ? cause.message : "요청을 접수하지 못했습니다. 다시 시도해 주세요.");
      }
    } finally {
      if (submitController.current === controller) {
        submitController.current = null;
        setSubmitting(false);
      }
    }
  }

  function photoImage(photo: KioskPhoto, placement: "tile" | "request" | "viewer" = "viewer") {
    const thumb = placement !== "viewer";
    // The server provides its own resized, versioned image variants.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={kioskMediaUrl(project.slug, photo.id, photo.asset_id, thumb)}
      alt={thumb ? "" : "선택한 사진"} loading={thumb ? "lazy" : "eager"} draggable={false}
      onLoad={placement === "tile" && !gridMode ? setTileZoom : undefined} />;
  }

  const gallery = !finaleActive && !standbyActive && !presentationScreen && (
    <main data-grid-gallery={gridMode || undefined} className={showEventFooter ? `${css.kiosk} ${css.withFooter}` : css.kiosk} style={{
      "--kiosk-brand": project.brand_color, "--kiosk-brand-ink": buttonInk(project.brand_color),
    } as CSSProperties}>
      <header className={css.hero}>
        {gridMode && !phone && <div className={css.galleryActions}>
          <KioskViewportControls fullscreen={fullscreen} />
          <button type="button" className={css.secondaryButton} onClick={returnToStandby}>처음 화면</button>
        </div>}
        {presentation.logo_asset_id && (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img className={css.logo} src={kioskMediaUrl(project.slug, "logo", presentation.logo_asset_id)}
            alt="" draggable={false} onContextMenu={(event) => event.preventDefault()} />
        )}
        <h1>{presentation.event_name}</h1>
        {(project.event_datetime || project.venue) && (
          <p>{[project.event_datetime, project.venue].filter(Boolean).join(" · ")}</p>
        )}
      </header>
      <section className={css.content}>
        {features.search_enabled && <form className={css.search} onSubmit={search}>
          <label htmlFor="kiosk-name">이름으로 내 사진 찾기</label>
          <div className={css.searchRow}>
            <input id="kiosk-name" type="search" value={input} maxLength={80} onChange={(event) => changeSearch(event.target.value)}
              placeholder="이름을 입력해 주세요" autoComplete="off" enterKeyHint="search" />
            <button className={css.brandButton} type="submit"><Search size={20} /> 검색</button>
          </div>
        </form>}
        <header className={css.results}>
          <h2>{query.name ? query.name + " 님의 사진" : "전체 사진"}{(query.name ? !loading : phone && currentPhotos !== null) && ` ${photos.length}장`}</h2>
          <div>
            {query.name && <button type="button" className={css.secondaryButton} onClick={reset}>전체 사진</button>}
            <button type="button" className={css.secondaryButton} disabled={refreshing}
              onClick={refreshPhotos}>
              <RefreshCw size={18} aria-hidden="true" />{refreshing ? "불러오는 중…" : "새로고침"}
            </button>
            {mailEnabled && query.name && photos.length > 0 && <MailButton onClick={() => requestPhotos(photos)} />}
          </div>
        </header>
        {loading && <p className={css.message} role="status">사진을 불러오는 중입니다.</p>}
        {error?.validationMessage && <p className={css.message} role="status">{error.validationMessage}</p>}
        {phone && error && !error.validationMessage && <p className={css.message} role="status">사진을 불러오지 못했습니다. 새로고침해 주세요.</p>}
        {!loading && !error && photos.length === 0 && (
          <p className={css.message}>{query.name ? "찾은 사진이 없습니다. 이름을 확인해 주세요." : "아직 올라온 사진이 없습니다."}</p>
        )}
        {photos.length > 0 && (
          <div className={css.grid}>
            {photos.map((photo, index) => (
              <button key={photo.id} className={css.tile} type="button" onClick={() => setViewer(photo)} disabled={!canOpenPhoto}
                aria-label={canOpenPhoto ? `사진 ${index + 1} 크게 보기` : `사진 ${index + 1}`} onContextMenu={(event) => event.preventDefault()}>
                {photoImage(photo, "tile")}
              </button>
            ))}
          </div>
        )}
      </section>

      {showEventFooter && (
        <footer className={css.eventFooter}>
          <p>행사 종료 후, 전체 사진으로 공유됩니다.</p>
          <p lang="en">Powered by JakeImageLab</p>
        </footer>
      )}

      <dialog ref={modal} className={viewer ? css.lightbox : css.dialog} aria-labelledby="kiosk-dialog-title"
        onCancel={(event) => { event.preventDefault(); if (success) reset(); else close(); }}
        onKeyDown={(event) => {
          if (!viewer || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
          event.preventDefault();
          movePhoto(event.key === "ArrowLeft" ? -1 : 1);
        }}>
        {hasDialog && disconnected && <KioskConnectionDot />}
        {viewerPhoto && (
          <>
            <header className={css.lightboxBar}>
              <h2 id="kiosk-dialog-title">사진 보기</h2>
              {phone && gridMode && presentation.photo_qr_enabled && <a className={css.receivePhoto}
                href={kioskMediaUrl(project.slug, viewerPhoto.id, viewerPhoto.asset_id) + "&download=1"}
                download={kioskJpegFileName(viewerPhoto.file_name)}>
                <Download size={19} aria-hidden="true" />사진 받기
              </a>}
              {mailEnabled && <MailButton onClick={() => requestPhotos([viewerPhoto])} />}
              <button className={css.close} type="button" aria-label="사진 닫기" onClick={close}><X size={25} /></button>
            </header>
            <div className={css.largePhoto} onContextMenu={(event) => event.preventDefault()}
              onTouchStart={(event) => {
                const touch = event.touches[0];
                swipeStart.current = event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null;
              }}
              onTouchCancel={() => { swipeStart.current = null; }}
              onTouchEnd={(event) => {
                const start = swipeStart.current;
                swipeStart.current = null;
                const touch = event.changedTouches[0];
                if (!start || !touch) return;
                const distance = touch.clientX - start.x;
                if (Math.abs(distance) >= 48 && Math.abs(distance) > Math.abs(touch.clientY - start.y)) {
                  movePhoto(distance > 0 ? -1 : 1);
                }
              }}>
              {photoImage(viewerPhoto)}
              {photos.length > 1 && <>
                <button className={`${css.photoNav} ${css.previousPhoto}`} type="button" aria-label="이전 사진"
                  onClick={() => movePhoto(-1)} disabled={viewerIndex <= 0}><ChevronLeft size={28} /></button>
                <button className={`${css.photoNav} ${css.nextPhoto}`} type="button" aria-label="다음 사진"
                  onClick={() => movePhoto(1)} disabled={viewerIndex < 0 || viewerIndex >= photos.length - 1}><ChevronRight size={28} /></button>
              </>}
            </div>
          </>
        )}
        {mailEnabled && draft && (
          <>
            <header className={css.dialogBar}>
              <h2 id="kiosk-dialog-title">요청 사진</h2>
              <button className={css.close} type="button" aria-label="메일요청 닫기" onClick={close}><X size={24} /></button>
            </header>
            <ul className={css.requestPhotos}>
              {draft.photos.map((photo) => (
                <li key={photo.id} onContextMenu={(event) => event.preventDefault()}>
                  {photoImage(photo, "request")}
                </li>
              ))}
            </ul>
            <form className={css.requestForm} key={draft.id} onSubmit={submit} autoComplete="off">
              <fieldset disabled={submitting}>
                <label>성함 <span>필수</span><input name="name" defaultValue={draft.name} autoComplete="off" maxLength={80} required /></label>
                <label>소속 <span>선택</span><input name="organization" autoComplete="off" maxLength={150} /></label>
                <label>연락처 <span>필수</span><input name="phone" type="tel" autoComplete="off" maxLength={40} required /></label>
                <label>메일주소 <span>필수</span><input name="email" type="email" autoComplete="off" autoCapitalize="none" maxLength={254} required /></label>
                {submitError && <p className={css.formError} role="alert">{submitError}</p>}
                <button className={css.brandButton} type="submit">{submitting ? "접수 중…" : "요청하기"}</button>
              </fieldset>
            </form>
          </>
        )}
        {success && (
          <div className={css.success} role="status">
            <Check size={44} />
            <h2 id="kiosk-dialog-title">요청이 접수되었습니다</h2>
          </div>
        )}
      </dialog>
    </main>
  );

  return (
    <div className={css.surface} data-kiosk-presentation={presentationScreen || undefined} data-phone-gallery={phone || undefined}
      onContextMenu={(event) => event.preventDefault()}>
      {gridMode && !phone && <KioskStandby active={standbyActive} slug={project.slug} title={presentation.event_name}
        logoAssetId={presentation.logo_asset_id} slogan={presentation.grid_slogan}
        backgroundAssetId={presentation.grid_background_asset_id} photos={allPhotos ?? noPhotos} photosReady={allPhotos !== null}
        grid={presentation} orientation={orientation}
        onOpen={presentationScreen || lightStandby ? undefined : () => setGalleryOpen(true)}
        onOpenPhoto={!presentationScreen && presentation.photo_enlarge_enabled ? openStandbyPhoto : undefined}
        onRefresh={lightStandby && !presentationScreen ? refreshPhotos : undefined} refreshing={refreshing}
        controls={standbyActive && !lightStandby && (!presentationScreen || !fullscreen.active) && (
          <KioskViewportControls orientation={presentationScreen ? undefined : orientation}
            onOrientationChange={presentationScreen ? undefined : setOrientation} fullscreen={fullscreen} />
        )} />}
      {standbyPhoto && <KioskPhotoZoom key={standbyPhoto.id} slug={project.slug} title={presentation.event_name}
        logoAssetId={presentation.logo_asset_id} photo={standbyPhoto} qrEnabled={presentation.photo_qr_enabled} onClose={closeStandbyPhoto} />}
      {gallery}
      {finale && <KioskFinalePlayback key={command?.commandId ?? "local"} api={api} slug={project.slug} source={finale} />}
      {disconnected && !hasDialog && !finaleActive && !presentationScreen && <KioskConnectionDot />}
      {!phone && !presentationScreen && <KioskFieldControls
        onRefresh={finaleActive ? undefined : refreshPhotos} onStandby={returnToStandby} fullscreen={fullscreen}
        onPlayFinale={gridMode && !finaleActive ? playFinale : undefined}
        orientation={gridMode && !finaleActive ? orientation : undefined}
        onOrientationChange={gridMode && !finaleActive ? setOrientation : undefined} />}
    </div>
  );
}
