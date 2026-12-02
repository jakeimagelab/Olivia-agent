/* eslint-disable @next/next/no-img-element -- Private previews use short-lived signed URLs. */
"use client";

import { ArrowDownToLine, ChevronLeft, ChevronRight, ImageIcon, UserRound, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { resolvePersonSelectDeliveryDownloadMode } from "@/lib/person-select/deliveries";
import { GALLERY_STAFF_NAME, PERSON_SELECT_GALLERY_KIND_LABELS, PERSON_SELECT_GALLERY_SHARED_KINDS, type GalleryViewer } from "@/lib/person-select/gallery";
import { downloadGalleryFiles, GalleryRequestError, galleryRequest, type GalleryEvent, type GalleryPhoto, type GalleryResponse } from "./eventGalleryClient";
import styles from "./PersonSelectEventGallery.module.css";

export type EventGalleryEntry = "landing" | "login" | "shared" | "mine";
type SharedFilter = "all" | "staff" | typeof PERSON_SELECT_GALLERY_SHARED_KINDS[number];

function GalleryLogo({ event, className }: { event: GalleryEvent; className?: string }) {
  return event.brand_settings.logoUrl
    ? <img className={className} src={event.brand_settings.logoUrl} alt={event.title} />
    : <strong className={className}>{event.title}</strong>;
}

function GalleryFooter({ text }: { text?: string }) {
  return <footer className={styles.footer}>
    {text ? <p className={styles.footerText}>{text}</p> : null}
    <p>Powered by PhotoClinic</p>
  </footer>;
}

function GalleryLightbox({ photos, activeId, onChange, onClose, onDownload, canDownload }: {
  photos: GalleryPhoto[];
  activeId: string;
  onChange: (id: string) => void;
  onClose: () => void;
  onDownload: (photo: GalleryPhoto) => void;
  canDownload: (photo: GalleryPhoto) => boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const index = photos.findIndex((photo) => photo.id === activeId);
  const photo = photos[index];
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const move = (direction: number) => {
    const next = photos[index + direction];
    if (next) onChange(next.id);
  };
  if (!photo) return null;
  return <dialog
    ref={dialog}
    className={styles.lightbox}
    aria-label="사진 크게 보기"
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onKeyDown={(event) => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        move(event.key === "ArrowLeft" ? -1 : 1);
      }
    }}
  >
    <section className={styles.lightboxContent}>
      <div className={styles.lightboxBar}>
        <span>{PERSON_SELECT_GALLERY_KIND_LABELS[photo.kind]} · {index + 1} / {photos.length}</span>
        <button type="button" className={styles.iconButton} onClick={onClose} aria-label="크게 보기 닫기"><X size={22} /></button>
      </div>
      <div className={styles.lightboxMedia}>
        <img src={photo.preview_url ?? undefined} alt={photo.fileName} />
        <button type="button" className={styles.iconButton} onClick={() => move(-1)} disabled={index === 0} aria-label="이전 사진"><ChevronLeft /></button>
        <button type="button" className={styles.iconButton} onClick={() => move(1)} disabled={index === photos.length - 1} aria-label="다음 사진"><ChevronRight /></button>
      </div>
      <div className={styles.lightboxBar}>
        <span>{photo.fileName}</span>
        {canDownload(photo) ? <button type="button" className={styles.subtleButton} onClick={() => onDownload(photo)}><ArrowDownToLine size={17} /> 원본 다운로드</button> : null}
      </div>
    </section>
  </dialog>;
}

function PhotoGrid({ photos, kind, canDownload, onOpen, onDownload, downloading }: {
  photos: GalleryPhoto[];
  kind: "mine" | "group" | "viewOnly";
  canDownload: (photo: GalleryPhoto) => boolean;
  onOpen: (id: string) => void;
  onDownload: (photo: GalleryPhoto) => void;
  downloading: boolean;
}) {
  return <div className={styles.photoGrid} data-kind={kind}>
    {photos.map((photo) => <article key={photo.id} className={styles.photoCard}>
      <button type="button" className={styles.photoPreview} disabled={!photo.preview_url} onClick={() => onOpen(photo.id)} aria-label={`${photo.fileName} 크게 보기`}>
        {photo.preview_url
          ? <img src={photo.preview_url} alt={photo.fileName} loading="lazy" decoding="async" />
          : <span className={styles.missingPreview}><ImageIcon size={20} />미리보기 준비 중</span>}
      </button>
      {kind === "mine" ? <span className={styles.photoKind}>{PERSON_SELECT_GALLERY_KIND_LABELS[photo.kind]}</span> : null}
      {kind === "mine" && photo.coOwnerNames?.length ? <span className={styles.coOwner}>
        {photo.coOwnerNames.map((name) => name.endsWith("원장님") ? name : `${name} 원장님`).join(" · ")}과 함께
      </span> : null}
      {photo.downloadable ? <button type="button"
        className={kind === "mine" ? styles.photoDownload : styles.groupDownload}
        aria-label={`${photo.fileName} 원본 다운로드`}
        disabled={downloading || !canDownload(photo)}
        onClick={() => onDownload(photo)}>
        <ArrowDownToLine size={16} />
      </button> : null}
    </article>)}
  </div>;
}

export function PersonSelectEventGallery({ slug, event, published, initialView = "landing" }: {
  slug: string;
  event: GalleryEvent;
  published: boolean;
  initialView?: EventGalleryEntry;
}) {
  const [view, setView] = useState<EventGalleryEntry>(published ? initialView : "landing");
  const [filter, setFilter] = useState<SharedFilter>("all");
  const [data, setData] = useState<GalleryResponse | null>(null);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [authError, setAuthError] = useState("");
  const [authPending, setAuthPending] = useState(false);
  const [activePhoto, setActivePhoto] = useState<string | null>(null);
  const [downloadStatus, setDownloadStatus] = useState("");
  const [downloadError, setDownloadError] = useState("");
  const downloadController = useRef<AbortController | null>(null);
  const requestedView = useRef<"shared" | "mine">(initialView === "mine" ? "mine" : "shared");
  const apiBase = `/api/pick/${encodeURIComponent(slug)}`;
  const inGallery = view === "shared" || view === "mine";
  const go = useCallback((next: EventGalleryEntry) => {
    setView(next);
    setActivePhoto(null);
    setLoadError("");
    const url = new URL(window.location.href);
    if (next === "landing") url.searchParams.delete("view");
    else url.searchParams.set("view", next);
    window.history.replaceState(null, "", url);
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    if (!inGallery || data) return;
    const controller = new AbortController();
    void galleryRequest<GalleryResponse>(`${apiBase}/gallery`, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setData(result);
        if (result.role === "staff" && view === "mine") go("shared");
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error instanceof GalleryRequestError && error.status === 401) {
          requestedView.current = view === "mine" ? "mine" : "shared";
          go("login");
        } else {
          setLoadError(error instanceof Error ? error.message : "사진을 불러오지 못했습니다.");
        }
      });
    return () => controller.abort();
  }, [apiBase, attempt, data, go, inGallery, view]);
  useEffect(() => () => downloadController.current?.abort(), []);

  async function login(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (authPending || !name.trim() || !/^\d{4}$/u.test(pin)) return;
    setAuthPending(true);
    setAuthError("");
    try {
      const { role } = await galleryRequest<{ role: GalleryViewer["role"] }>(`${apiBase}/login`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, pin }),
      });
      setPin("");
      setFilter("all");
      go(role === "staff" ? "shared" : requestedView.current);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "본인 확인에 실패했어요.");
    } finally {
      setAuthPending(false);
    }
  }

  async function logout() {
    setAuthPending(true);
    try {
      await galleryRequest(`${apiBase}/logout`, { method: "POST" });
      downloadController.current?.abort();
      setDownloadStatus("");
      setDownloadError("");
      setData(null);
      setName("");
      setFilter("all");
      requestedView.current = "shared";
      go("landing");
    } catch {
      setLoadError("로그아웃하지 못했습니다. 다시 시도해 주세요.");
    } finally {
      setAuthPending(false);
    }
  }

  function canDownload(photo: GalleryPhoto) {
    return Boolean(photo.downloadable && (photo.kind === "group" || data?.role === "staff"
      ? data?.access.group.downloadAvailable : data?.access.downloadAvailable));
  }
  async function download(photo?: GalleryPhoto) {
    if (!data || downloadController.current || (photo ? !canDownload(photo) : !data.access.downloadAvailable)) return;
    const controller = new AbortController();
    downloadController.current = controller;
    setDownloadError("");
    setDownloadStatus("원본을 준비하고 있어요.");
    try {
      await downloadGalleryFiles({
        apiBase,
        target: photo ? { deliveryId: photo.id } : { scope: "mine" },
        useArchive: !photo && resolvePersonSelectDeliveryDownloadMode(data.mine.length) === "nas",
        signal: controller.signal,
        onProgress: setDownloadStatus,
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof GalleryRequestError && error.status === 401) {
        requestedView.current = view === "mine" ? "mine" : "shared";
        setData(null);
        go("login");
      } else {
        setDownloadError(error instanceof Error ? error.message : "다운로드에 실패했어요.");
      }
    } finally {
      downloadController.current = null;
      if (!controller.signal.aborted) setDownloadStatus("");
    }
  }

  const currentEvent = data?.event ?? event;
  const brand = currentEvent.brand_settings;
  const isStaff = data?.role === "staff";
  const mine = view === "mine" && !isStaff;
  const staffCount = isStaff ? data.shared.filter((photo) => photo.isStaffLabel).length : 0;
  const visible = mine ? data?.mine ?? [] : (data?.shared ?? []).filter((photo) =>
    filter === "all" || photo.kind === filter || (filter === "staff" && isStaff && photo.isStaffLabel));
  const together = mine ? visible.filter((photo) => photo.coOwnerNames?.length) : [];
  const solo = mine ? visible.filter((photo) => !photo.coOwnerNames?.length) : [];
  const visiblePreviews = (mine ? [...solo, ...together] : visible).filter((photo) => photo.preview_url);
  const meta = [brand.eventDateText, brand.placeText].filter(Boolean).join(" | ");
  const expiresAt = data?.access.expiresAt;
  const expiryDate = expiresAt ? new Intl.DateTimeFormat("ko-KR", {
    dateStyle: "long", timeZone: "Asia/Seoul",
  }).format(new Date(expiresAt)) : "";
  const accentStyle = brand.accentColor ? { "--gallery-accent": brand.accentColor } as CSSProperties : undefined;

  return <main className={styles.root} data-view={view} style={accentStyle}>
    {view === "landing" ? <div className={styles.landing}>
      {brand.keyVisualUrl ? <img className={styles.keyVisual} src={brand.keyVisualUrl} alt="" /> : null}
      <div className={styles.landingHeader}>
        <GalleryLogo event={currentEvent} className={styles.heroLogo} />
        {meta ? <p>{meta}</p> : null}
      </div>
      <div className={styles.landingContent}>
        {brand.tagline ? <h1 className={styles.tagline}>{brand.tagline}</h1> : null}
        <p>{published ? <>{currentEvent.title} 현장 사진이 준비되었습니다.<br />본인 확인 후 사진을 보실 수 있습니다.</> : "행사 사진 공개를 준비하고 있어요."}</p>
        <button type="button" className={styles.primary} disabled={!published} onClick={() => go("login")}>
          사진 보러 가기
        </button>
        <GalleryFooter text={brand.footerText} />
      </div>
    </div> : view === "login" ? <div className={styles.auth}>
      {brand.keyVisualUrl ? <img className={styles.authVisual} src={brand.keyVisualUrl} alt="" /> : null}
      <button type="button" className={`${styles.iconButton} ${styles.backButton}`} aria-label="첫 화면" onClick={() => go("landing")}><ChevronLeft size={24} /></button>
      <form className={styles.authForm} onSubmit={login}>
        <GalleryLogo event={currentEvent} className={styles.authLogo} />
        <h1>본인 확인</h1>
        <p className={styles.description}>이름과 안내받은 비밀번호 4자리를 입력해 주세요.<br />앨러간 직원은 이름에 ‘앨러간’을 입력해 주세요.</p>
        <label className={styles.inputLabel}>이름
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="이름을 입력해 주세요" required maxLength={120} />
        </label>
        <label className={styles.inputLabel}>비밀번호 4자리
          <input type="password" inputMode="numeric" autoComplete="one-time-code" value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/gu, "").slice(0, 4))}
            maxLength={4} pattern="[0-9]{4}" placeholder="• • • •" required />
        </label>
        {authError ? <p className={styles.error} role="alert">{authError}</p> : null}
        <div className={styles.authActions}>
          <button type="submit" className={styles.primary} disabled={authPending || !name.trim() || pin.length !== 4}>
            {authPending ? "확인 중" : "확인"}
          </button>
          <p className={styles.contact}>비밀번호를 받지 못하셨다면 포토클리닉으로 문의해 주세요.</p>
        </div>
      </form>
      <GalleryFooter />
    </div> : <div className={styles.gallery}>
      <header className={styles.header}>
        <GalleryLogo event={currentEvent} className={styles.logo} />
        {data ? <div className={styles.viewer}>
          <span>{isStaff ? `${GALLERY_STAFF_NAME} 직원` : `${data.viewer.displayName} 님`}</span>
          <button type="button" className={styles.logout} disabled={authPending} onClick={() => void logout()}>로그아웃</button>
        </div> : null}
      </header>
      <div className={styles.galleryContent}>
        {loadError ? <div className={styles.notice} role="alert">
          <p>{loadError}</p>
          {!data ? <button type="button" className={styles.subtleButton} onClick={() => { setLoadError(""); setAttempt((value) => value + 1); }}>다시 시도</button> : null}
        </div> : null}
        {!data ? !loadError ? <p className={styles.empty} role="status">행사 사진을 불러오는 중이에요.</p> : null : <>
          <h1>{mine ? <><span>{data.viewer.displayName}</span> 님의 사진</> : "현장 사진"}</h1>
          <p className={styles.description}>{mine ? "본인에게 배정된 사진입니다." : "모든 참석자가 함께 보는 사진입니다"}</p>
          <div className={styles.pills} aria-label={mine ? "사진 보기" : "현장 사진 종류"}>
            {mine ? <>
              <button type="button" onClick={() => go("shared")}>함께 보는 사진</button>
              <button type="button" aria-pressed="true"><UserRound size={15} />내 사진만</button>
            </> : <>{(["all", ...PERSON_SELECT_GALLERY_SHARED_KINDS] as const).map((kind) =>
              <button type="button" key={kind} aria-pressed={filter === kind} onClick={() => setFilter(kind)}>
                {kind === "all" ? "전체" : kind === "group" ? "단체" : PERSON_SELECT_GALLERY_KIND_LABELS[kind]}
              </button>)}
              {isStaff ? <button type="button" aria-pressed={filter === "staff"} onClick={() => setFilter("staff")}>앨러간 {staffCount.toLocaleString()}</button> : null}
            </>}
          </div>
          {!visible.length ? <p className={styles.empty}>{mine ? "아직 등록된 내 사진이 없습니다." : "아직 등록된 사진이 없습니다."}</p> : mine
            ? <>
              {solo.length ? <PhotoGrid photos={solo} kind="mine" canDownload={canDownload} onOpen={setActivePhoto}
                onDownload={(photo) => void download(photo)} downloading={Boolean(downloadStatus)} /> : null}
              {together.length ? <section className={`${styles.photoSection} ${styles.together}`}>
                <h2>함께 찍은 사진</h2>
                <PhotoGrid photos={together} kind="mine" canDownload={canDownload} onOpen={setActivePhoto}
                  onDownload={(photo) => void download(photo)} downloading={Boolean(downloadStatus)} />
              </section> : null}
            </>
            : PERSON_SELECT_GALLERY_SHARED_KINDS.map((kind) => {
              const photos = visible.filter((photo) => photo.kind === kind);
              if (!photos.length) return null;
              return <section className={styles.photoSection} key={kind}>
                <h2>{PERSON_SELECT_GALLERY_KIND_LABELS[kind]} <span>{photos.some(canDownload)
                  ? "원본 다운로드 가능" : photos.some((photo) => photo.downloadable) ? "원본 보관 기간 종료" : "보기만 가능"}</span></h2>
                <PhotoGrid photos={photos} kind={kind === "group" ? "group" : "viewOnly"} canDownload={canDownload}
                  onOpen={setActivePhoto} onDownload={(photo) => void download(photo)} downloading={Boolean(downloadStatus)} />
              </section>;
            })}
        </>}
      </div>
      {data ? <div className={styles.bottomBar}>
        {downloadStatus ? <p role="status">{downloadStatus}</p> : null}
        {downloadError ? <p className={styles.error} role="alert">{downloadError}</p> : null}
        {mine ? <>
          {expiryDate && data.mine.length ? <p>{data.access.downloadAvailable ? `${expiryDate}까지 원본을 받을 수 있어요.` : "원본 보관 기간이 끝났습니다."}</p> : null}
          <button type="button" className={styles.primary} disabled={!data.mine.length || !data.access.downloadAvailable || Boolean(downloadStatus)}
            onClick={() => void download()}><ArrowDownToLine size={20} />원본 전체 다운로드</button>
        </> : !isStaff ? <button type="button" className={styles.primary} onClick={() => go("mine")}><ArrowDownToLine size={20} />내 사진 보기 · 원본 받기</button> : null}
        <GalleryFooter />
      </div> : <GalleryFooter />}
      {activePhoto && visiblePreviews.some((photo) => photo.id === activePhoto) ? <GalleryLightbox photos={visiblePreviews} activeId={activePhoto}
        onChange={setActivePhoto} onClose={() => setActivePhoto(null)} canDownload={canDownload}
        onDownload={(photo) => { setActivePhoto(null); void download(photo); }} /> : null}
    </div>}
  </main>;
}
