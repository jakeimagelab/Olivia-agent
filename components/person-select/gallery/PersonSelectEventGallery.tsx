/* eslint-disable @next/next/no-img-element -- Private previews use short-lived signed URLs. */
"use client";

import { ArrowDownToLine, ChevronLeft, ChevronRight, ImageIcon, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { resolvePersonSelectDeliveryDownloadMode } from "@/lib/person-select/deliveries";
import {
  compareGalleryFolderSortKeys, galleryPhotoFolderSortKey, GALLERY_STAFF_NAME, GALLERY_STAFF_PHOTO_ZONE, PERSON_SELECT_GALLERY_DISPLAY_KINDS, PERSON_SELECT_GALLERY_DISPLAY_LABELS,
  PERSON_SELECT_GALLERY_PERSONAL_KINDS, PERSON_SELECT_GALLERY_SHARED_DISPLAY_KINDS,
  type GalleryPersonalGroup, type GalleryPhotoDisplayKind, type GalleryViewer,
} from "@/lib/person-select/gallery";
import { downloadGalleryFiles, GalleryRequestError, galleryRequest, isGalleryAppleMobile,
  type GalleryEvent, type GalleryPhoto, type GalleryReadyDownload, type GalleryResponse } from "./eventGalleryClient";
import { GallerySaveDialog } from "./GallerySaveDialog";
import styles from "./PersonSelectEventGallery.module.css";

export type EventGalleryEntry = "landing" | "login" | "shared" | "mine";
type SharedFilter = "all" | "staff" | "personal" | "unassigned" | typeof PERSON_SELECT_GALLERY_SHARED_DISPLAY_KINDS[number];
const kakaoNoticeKey = "person-select-kakao-notice-dismissed";
const staffPersonHistoryKey = "personSelectGalleryStaffPersonId";

export function resolveEventGalleryDefaultView(role: GalleryViewer["role"], mineCount: number): "mine" | "shared" {
  return role === "attendee" && mineCount > 0 ? "mine" : "shared";
}

export function isKakaoTalkBrowser(userAgent: string) {
  return /KAKAOTALK/iu.test(userAgent);
}

function readKakaoNotice() {
  if (!isKakaoTalkBrowser(navigator.userAgent)) return false;
  try {
    return window.sessionStorage.getItem(kakaoNoticeKey) !== "1";
  } catch {
    return true;
  }
}

function subscribeToKakaoNotice(listener: () => void) {
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

function KakaoNotice() {
  const visible = useSyncExternalStore(subscribeToKakaoNotice, readKakaoNotice, () => false);
  const [dismissed, setDismissed] = useState(false);
  if (!visible || dismissed) return null;
  return <aside className={styles.kakaoNotice} aria-label="카카오톡 브라우저 안내">
    <p>원본 저장이 안 되면 ⋮ 메뉴 → 다른 브라우저로 열기를 눌러 주세요</p>
    <button type="button" className={styles.iconButton} aria-label="카카오톡 안내 닫기" onClick={() => {
      setDismissed(true);
      try {
        window.sessionStorage.setItem(kakaoNoticeKey, "1");
      } catch {
        // The notice can still be dismissed when the webview blocks storage.
      }
    }}><X size={17} /></button>
  </aside>;
}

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

function groupPhotosByDisplayKind<K extends GalleryPhotoDisplayKind>(photos: readonly GalleryPhoto[], kinds: readonly K[]) {
  return kinds.map((kind) => ({
    kind, photos: photos.filter((photo) => (photo.displayKind ?? photo.kind) === kind),
  })).filter((group) => group.photos.length > 0);
}

function GalleryLightbox({ photos, activeId, onChange, onClose, onDownload, canDownload, staffPersonal }: {
  photos: GalleryPhoto[];
  activeId: string;
  onChange: (id: string) => void;
  onClose: () => void;
  onDownload: (photo: GalleryPhoto) => void;
  canDownload: (photo: GalleryPhoto) => boolean;
  staffPersonal?: boolean;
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
  const kind = photo.displayKind ?? photo.kind;
  const label = PERSON_SELECT_GALLERY_DISPLAY_LABELS[staffPersonal && kind === "closeup" ? "sketch" : kind];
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
        <span>{label} · {index + 1} / {photos.length}</span>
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

function PhotoGrid({ photos, kind, canDownload, onOpen, onDownload, downloading, showKindBadge = true }: {
  photos: GalleryPhoto[];
  kind: "mine" | "group" | "viewOnly";
  canDownload: (photo: GalleryPhoto) => boolean;
  onOpen: (id: string) => void;
  onDownload: (photo: GalleryPhoto) => void;
  downloading: boolean;
  showKindBadge?: boolean;
}) {
  const renderGrid = (items: readonly GalleryPhoto[]) => <div className={styles.photoGrid} data-kind={kind}>
    {items.map((photo) => <article key={photo.id} className={styles.photoCard}>
      <button type="button" className={styles.photoPreview} disabled={!photo.preview_url} onClick={() => onOpen(photo.id)} aria-label={`${photo.fileName} 크게 보기`}>
        {photo.preview_url
          ? <img src={photo.preview_url} alt={photo.fileName} loading="lazy" decoding="async" />
          : <span className={styles.missingPreview}><ImageIcon size={20} />미리보기 준비 중</span>}
      </button>
      {kind === "mine" && showKindBadge ? <span className={styles.photoKind}>{PERSON_SELECT_GALLERY_DISPLAY_LABELS[photo.displayKind ?? photo.kind]}</span> : null}
      {kind === "mine" && photo.coOwnerNames?.length ? <span className={styles.coOwner}>
        {photo.coOwnerNames.map((name) => name.endsWith("원장님") ? name : `${name} 원장님`).join(" · ")}과 함께
      </span> : null}
      {photo.downloadable ? <button type="button"
        className={styles.photoDownload}
        aria-label={`${photo.fileName} 원본 다운로드`}
        disabled={downloading || !canDownload(photo)}
        onClick={() => onDownload(photo)}>
        <span className={styles.downloadGlyph}><ArrowDownToLine size={15} aria-hidden="true" /></span>
      </button> : null}
    </article>)}
  </div>;
  const sections = kind === "mine" ? groupPhotosByDisplayKind(photos, PERSON_SELECT_GALLERY_DISPLAY_KINDS) : [];
  return sections.length > 1 ? sections.map((section) => <section key={section.kind} className={styles.personalPhotoSection}>
    <h3>{PERSON_SELECT_GALLERY_DISPLAY_LABELS[section.kind]} <small className={styles.sectionCount}>{section.photos.length.toLocaleString()}</small></h3>
    {renderGrid(section.photos)}
  </section>) : renderGrid(photos);
}

type StaffPhotoControls = Pick<Parameters<typeof PhotoGrid>[0], "canDownload" | "onDownload" | "downloading"> & {
  apiBase: string;
  onSessionExpired: () => void;
};
type StaffPeoplePhotos = { groups: GalleryPersonalGroup[]; photos: GalleryPhoto[] };

function StaffPeopleGrid({ apiBase, query, personId, onSessionExpired, onOpenPerson, ...photoControls }: StaffPhotoControls & {
  query?: string;
  personId?: string;
  onOpenPerson?: (id: string) => void;
}) {
  const [result, setResult] = useState<StaffPeoplePhotos | null>(null);
  const [error, setError] = useState("");
  const [activePhoto, setActivePhoto] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(personId ? { personId } : { q: query ?? "" });
    const request = () => {
      void galleryRequest<StaffPeoplePhotos>(`${apiBase}/gallery/people?${params}`, { signal: controller.signal })
        .then((data) => { if (!controller.signal.aborted) setResult(data); })
        .catch((cause) => {
          if (controller.signal.aborted) return;
          if (cause instanceof GalleryRequestError && cause.status === 401) onSessionExpired();
          else setError(cause instanceof Error ? cause.message : "사진을 불러오지 못했어요.");
        });
    };
    const timer = personId ? undefined : window.setTimeout(request, 300);
    if (personId) request();
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [apiBase, onSessionExpired, personId, query]);

  if (error) return <p className={styles.error} role="alert">{error}</p>;
  if (!result) return <p className={styles.empty} role="status">{personId ? "사진을 불러오는 중이에요." : "원장님 사진을 찾는 중이에요."}</p>;
  if (!result.groups.length) return <p className={styles.empty} role="status">검색 결과가 없습니다</p>;

  const photosById = new Map(result.photos.map((photo) => [photo.id, photo]));
  const previews = groupPhotosByDisplayKind(result.photos, PERSON_SELECT_GALLERY_DISPLAY_KINDS)
    .flatMap(({ photos }) => photos).filter((photo) => photo.preview_url);
  return <>
    {result.groups.map((group) => {
      const photos = group.photoIds.flatMap((id) => {
        const photo = photosById.get(id);
        return photo ? [photo] : [];
      });
      const title = `${[group.displayName, group.hospitalName].filter(Boolean).join(" · ")} (${photos.length.toLocaleString()}장)`;
      return <section className={styles.photoSection} key={group.personId}>
        <h2>{onOpenPerson ? <button className={styles.staffResultTitle} type="button" onClick={() => onOpenPerson(group.personId)}>
          <span>{title}</span><ChevronRight size={17} aria-hidden="true" />
        </button> : title}</h2>
        {photos.length ? <PhotoGrid photos={photos} kind="mine" onOpen={setActivePhoto} {...photoControls} />
          : <p className={styles.description}>배정된 사진이 없습니다.</p>}
      </section>;
    })}
    {activePhoto && previews.some((photo) => photo.id === activePhoto) ? <GalleryLightbox photos={previews} activeId={activePhoto}
      onChange={setActivePhoto} onClose={() => setActivePhoto(null)} canDownload={photoControls.canDownload}
      onDownload={(photo) => { setActivePhoto(null); photoControls.onDownload(photo); }} /> : null}
  </>;
}

function StaffGallerySearch({ children, downloadStatus, downloadError, ...photoControls }: StaffPhotoControls & {
  children: ReactNode;
  downloadStatus: string;
  downloadError: string;
}) {
  const [value, setValue] = useState("");
  const [personId, setPersonId] = useState<string | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const query = value.trim();
  const viewingPerson = personId !== null;

  useEffect(() => {
    const readPersonFromHistory = () => {
      const id: unknown = window.history.state?.[staffPersonHistoryKey];
      setPersonId(typeof id === "string" ? id : null);
    };
    window.addEventListener("popstate", readPersonFromHistory);
    return () => window.removeEventListener("popstate", readPersonFromHistory);
  }, []);
  useEffect(() => {
    if (!viewingPerson) return;
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [viewingPerson]);

  function openPerson(id: string) {
    const current = window.history.state;
    const next = { ...current, [staffPersonHistoryKey]: id };
    if (current?.[staffPersonHistoryKey]) window.history.replaceState(next, "");
    else window.history.pushState(next, "");
    setPersonId(id);
  }

  function closePerson() {
    if (window.history.state?.[staffPersonHistoryKey] === personId) window.history.back();
    else setPersonId(null);
  }

  return <>
    <div className={styles.staffSearch} role="search" aria-label="원장님 사진 검색">
      <Search size={18} aria-hidden="true" />
      <input ref={searchInput} type="search" value={value} autoComplete="off"
        placeholder="원장님 이름 또는 병원명 검색" aria-label="원장님 이름 또는 병원명 검색"
        onChange={(e) => setValue(e.target.value)} />
      {value ? <button type="button" className={styles.iconButton} aria-label="검색어 지우기" onClick={() => {
        setValue("");
        searchInput.current?.focus();
      }}><X size={17} /></button> : null}
    </div>
    {query ? <StaffPeopleGrid key={query} query={query} onOpenPerson={openPerson} {...photoControls} /> : children}
    {personId ? <dialog ref={dialogRef} className={styles.staffPersonDialog} aria-label="원장님 사진 전체 보기" onCancel={(e) => {
      if (e.target !== e.currentTarget) return;
      e.preventDefault();
      closePerson();
    }}>
      <div className={styles.staffPersonBar}>
        <button type="button" className={styles.subtleButton} onClick={closePerson} aria-label="검색 결과로 돌아가기"><ChevronLeft size={18} />뒤로</button>
        {downloadStatus ? <p role="status">{downloadStatus}</p> : null}
        {downloadError ? <p className={styles.error} role="alert">{downloadError}</p> : null}
      </div>
      <div className={styles.staffPersonPhotos}><StaffPeopleGrid key={personId} personId={personId} {...photoControls} /></div>
      <GalleryFooter />
    </dialog> : null}
  </>;
}

export function PersonSelectEventGallery({ slug, event, published, initialView = "landing", previewData }: {
  slug: string;
  event: GalleryEvent;
  published: boolean;
  initialView?: EventGalleryEntry;
  previewData?: GalleryResponse;
}) {
  const [view, setView] = useState<EventGalleryEntry>(published || previewData ? initialView : "landing");
  const [filter, setFilter] = useState<SharedFilter>("all");
  const [liveData, setData] = useState<GalleryResponse | null>(null);
  const data = previewData ?? liveData;
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [authError, setAuthError] = useState("");
  const [authPending, setAuthPending] = useState(false);
  const [activePhoto, setActivePhoto] = useState<string | null>(null);
  const [downloadStatus, setDownloadStatus] = useState("");
  const [downloadError, setDownloadError] = useState("");
  const [readyDownload, setReadyDownload] = useState<GalleryReadyDownload | null>(null);
  const downloadController = useRef<AbortController | null>(null);
  const afterLogin = useRef(false);
  const galleryElement = useRef<HTMLDivElement>(null);
  const bottomActions = useRef<HTMLDivElement>(null);
  const apiBase = `/api/pick/${encodeURIComponent(slug)}`;
  const inGallery = view === "shared" || view === "mine";
  const go = useCallback((next: EventGalleryEntry) => {
    setView(next);
    setActivePhoto(null);
    setReadyDownload(null);
    setLoadError("");
    const url = new URL(window.location.href);
    if (next === "landing") url.searchParams.delete("view");
    else url.searchParams.set("view", next);
    window.history.replaceState(null, "", url);
    window.scrollTo(0, 0);
  }, []);
  const onSessionExpired = useCallback(() => { setData(null); go("login"); }, [go]);

  useEffect(() => {
    if (!inGallery || data) return;
    const controller = new AbortController();
    void galleryRequest<GalleryResponse>(`${apiBase}/gallery`, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        setData(result);
        if (afterLogin.current || (result.role === "staff" && view === "mine")) {
          afterLogin.current = false;
          const next = resolveEventGalleryDefaultView(result.role, result.mine.length);
          if (next !== view) go(next);
        }
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        if (error instanceof GalleryRequestError && error.status === 401) {
          go("login");
        } else {
          setLoadError(error instanceof Error ? error.message : "사진을 불러오지 못했습니다.");
        }
      });
    return () => controller.abort();
  }, [apiBase, attempt, data, go, inGallery, view]);
  useEffect(() => () => downloadController.current?.abort(), []);
  useEffect(() => () => {
    if (readyDownload?.file) URL.revokeObjectURL(readyDownload.url);
  }, [readyDownload]);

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
      afterLogin.current = true;
      setData(null);
      go(role === "staff" ? "shared" : "mine");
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
      afterLogin.current = false;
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
    const staffBundle = !photo && data.role === "staff";
    if (staffBundle && (!data.staffPhotos?.canDownloadAll || !data.access.group.downloadAvailable)) return;
    const controller = new AbortController();
    downloadController.current = controller;
    setDownloadError("");
    setDownloadStatus("원본을 준비하고 있어요.");
    try {
      await downloadGalleryFiles({
        apiBase,
        target: photo ? { deliveryId: photo.id } : { scope: staffBundle ? "staff" : "mine" },
        useArchive: !staffBundle && !photo && resolvePersonSelectDeliveryDownloadMode(data.mine.length) === "nas",
        downloadWatermark: data.event.brand_settings.downloadWatermark,
        title: data.event.title,
        signal: controller.signal,
        onProgress: setDownloadStatus,
        onReady: isGalleryAppleMobile(navigator.userAgent, navigator.maxTouchPoints) ? setReadyDownload : undefined,
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof GalleryRequestError && error.status === 401) {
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
  const keyVisualUrl = brand.keyVisualUrl;
  const isStaff = data?.role === "staff";
  const attendeeName = data?.viewer.displayName ?? "";
  const isInfinityGallery = slug === "aa-infinity-photo";
  const attendeeDisplayName = isInfinityGallery
    ? attendeeName.trim().normalize("NFC").replace(/\s*(?:원장님?|님)$/u, "")
    : attendeeName;
  const attendeeHonorific = isInfinityGallery ? "원장님" : " 님";
  const shared = isStaff ? data.shared : data?.shared.filter((photo) => !photo.isStaffLabel && photo.displayKind !== GALLERY_STAFF_PHOTO_ZONE) ?? [];
  const mine = view === "mine" && !isStaff;
  const mineCount = data?.mine.length ?? 0;
  const staffPhotos = isStaff ? data.staffPhotos : undefined;
  const staffPhotoCount = isStaff && staffPhotos ? shared.length + staffPhotos.personal.length + staffPhotos.unassigned.length : 0;
  const showMineButton = Boolean(data && !mine && !isStaff && mineCount);
  const showDownloadAll = Boolean(data && mine && !previewData);
  const showStaffDownloadAll = Boolean(staffPhotos?.canDownloadAll && staffPhotoCount);
  const showBottomActions = Boolean(inGallery && (showMineButton || showDownloadAll || showStaffDownloadAll || downloadStatus || downloadError));
  useEffect(() => {
    const gallery = galleryElement.current;
    const actions = bottomActions.current;
    if (!showBottomActions || !gallery || !actions) return;
    const measure = () => gallery.style.setProperty("--gallery-bottom-height", `${actions.offsetHeight}px`);
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(actions);
    return () => {
      observer?.disconnect();
      gallery.style.removeProperty("--gallery-bottom-height");
    };
  }, [showBottomActions]);
  const staffCount = isStaff ? shared.filter((photo) => photo.isStaffLabel).length : 0;
  const showingPersonal = isStaff && filter === "personal";
  const showingUnassigned = isStaff && filter === "unassigned";
  const showingShared = !mine && !showingPersonal && !showingUnassigned;
  const hasStaffPhotoZone = isStaff && shared.some((photo) => photo.displayKind === GALLERY_STAFF_PHOTO_ZONE);
  const staffPersonalPhotos = staffPhotos?.personal;
  const staffPersonalSections = useMemo(() => showingPersonal && staffPersonalPhotos
    ? groupPhotosByDisplayKind(staffPersonalPhotos, PERSON_SELECT_GALLERY_PERSONAL_KINDS).map(({ kind, photos }) => ({
      kind,
      label: PERSON_SELECT_GALLERY_DISPLAY_LABELS[kind === "closeup" ? "sketch" : kind],
      photos: photos.map((photo) => ({ photo, fileName: galleryPhotoFolderSortKey(photo.fileName) }))
        .sort((a, b) => compareGalleryFolderSortKeys(a.fileName, b.fileName))
        .map(({ photo }) => photo),
    })) : [], [showingPersonal, staffPersonalPhotos]);
  const visible = mine ? data?.mine ?? [] : showingPersonal ? staffPersonalPhotos ?? []
    : showingUnassigned ? staffPhotos?.unassigned ?? [] : shared.filter((photo) =>
    filter === "all" || (photo.displayKind ?? photo.kind) === filter || (filter === "staff" && isStaff && photo.isStaffLabel));
  const sharedSections = showingShared ? groupPhotosByDisplayKind(visible, PERSON_SELECT_GALLERY_SHARED_DISPLAY_KINDS) : [];
  const together = mine ? visible.filter((photo) => photo.coOwnerNames?.length) : [];
  const solo = mine ? visible.filter((photo) => !photo.coOwnerNames?.length) : [];
  const displayedPhotos = showingShared ? sharedSections.flatMap(({ photos }) => photos)
    : showingPersonal ? staffPersonalSections.flatMap(({ photos }) => photos)
    : (mine ? [solo, together] : [visible]).flatMap((photos) =>
      groupPhotosByDisplayKind(photos, PERSON_SELECT_GALLERY_DISPLAY_KINDS).flatMap((section) => section.photos));
  const visiblePreviews = displayedPhotos.filter((photo) => photo.preview_url);
  const meta = [brand.eventDateText, brand.placeText].filter(Boolean).join(" | ");
  const expiresAt = data?.access.expiresAt;
  const expiryDate = expiresAt ? new Intl.DateTimeFormat("ko-KR", {
    dateStyle: "long", timeZone: "Asia/Seoul",
  }).format(new Date(expiresAt)) : "";
  const accentStyle = brand.accentColor ? { "--gallery-accent": brand.accentColor } as CSSProperties : undefined;
  const withStaffSearch = (content: ReactNode) => isStaff ? <StaffGallerySearch apiBase={apiBase} onSessionExpired={onSessionExpired}
    canDownload={canDownload} onDownload={(photo) => void download(photo)} downloading={Boolean(downloadStatus)}
    downloadStatus={downloadStatus} downloadError={downloadError}>{content}</StaffGallerySearch> : content;

  return <main className={styles.root} data-view={view} style={accentStyle}>
    <KakaoNotice />
    {view === "landing" ? <div className={styles.landing} data-key-visual={Boolean(keyVisualUrl)}>
      {keyVisualUrl ? <div className={styles.keyVisualFrame}>
        <img className={styles.keyVisual} src={keyVisualUrl} alt={`${currentEvent.title} 행사 표지`} />
      </div> : <div className={styles.landingHeader}>
        <GalleryLogo event={currentEvent} className={styles.heroLogo} />
        {meta ? <p>{meta}</p> : null}
      </div>}
      <div className={styles.landingContent}>
        {!keyVisualUrl && brand.tagline ? <h1 className={styles.tagline}>{brand.tagline}</h1> : null}
        <p>{previewData ? "관리자 미리보기입니다." : published ? <>{keyVisualUrl ? "" : `${currentEvent.title} `}현장 사진이 준비되었습니다.<br />본인 확인 후 사진을 보실 수 있습니다.</> : "행사 사진 공개를 준비하고 있어요."}</p>
        <button type="button" className={styles.primary} disabled={!published && !previewData} onClick={() => go(previewData ? "shared" : "login")}>
          사진 보러 가기
        </button>
        <GalleryFooter text={keyVisualUrl ? undefined : brand.footerText} />
      </div>
    </div> : view === "login" ? <div className={styles.auth}>
      <button type="button" className={`${styles.iconButton} ${styles.backButton}`} aria-label="첫 화면" onClick={() => go("landing")}><ChevronLeft size={24} /></button>
      <form className={styles.authForm} onSubmit={login}>
        {keyVisualUrl ? <img className={styles.authVisual} src={keyVisualUrl} alt={`${currentEvent.title} 행사 표지`} />
          : <GalleryLogo event={currentEvent} className={styles.authLogo} />}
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
    </div> : <div className={styles.gallery} ref={galleryElement} data-bottom-actions={showBottomActions}>
      <header className={styles.header}>
        <GalleryLogo event={currentEvent} className={styles.logo} />
        {data ? <div className={styles.viewer}>
          <span>{previewData ? "미리보기 · " : ""}{isStaff ? `${GALLERY_STAFF_NAME} 직원` : `${attendeeDisplayName}${attendeeHonorific}`}</span>
          {previewData ? <button type="button" className={styles.logout} onClick={() => go("landing")}>표지 보기</button>
            : <button type="button" className={styles.logout} disabled={authPending} onClick={() => void logout()}>로그아웃</button>}
        </div> : null}
      </header>
      {data && !isStaff ? <nav className={styles.galleryTabs} aria-label="사진 보기">
        {mineCount > 0 ? <button type="button" aria-pressed={mine} onClick={() => go("mine")}>내 사진 {mineCount.toLocaleString()}</button> : null}
        <button type="button" aria-pressed={!mine} onClick={() => go("shared")}>현장 사진 {shared.length.toLocaleString()}</button>
      </nav> : null}
      <div className={styles.galleryContent}>
        {loadError ? <div className={styles.notice} role="alert">
          <p>{loadError}</p>
          {!data ? <button type="button" className={styles.subtleButton} onClick={() => { setLoadError(""); setAttempt((value) => value + 1); }}>다시 시도</button> : null}
        </div> : null}
        {!data ? !loadError ? <p className={styles.empty} role="status">행사 사진을 불러오는 중이에요.</p> : null : withStaffSearch(<>
          {!mine ? <div className={styles.pills} role="group" aria-label="현장 사진 종류">
            {(["all", ...PERSON_SELECT_GALLERY_SHARED_DISPLAY_KINDS] as const)
              .filter((kind) => kind !== GALLERY_STAFF_PHOTO_ZONE || hasStaffPhotoZone).map((kind) =>
              <button type="button" key={kind} aria-pressed={filter === kind} onClick={() => setFilter(kind)}>
                {kind === "all" ? "전체" : kind === "group" ? "단체" : PERSON_SELECT_GALLERY_DISPLAY_LABELS[kind]}
              </button>)}
              {isStaff ? <button type="button" aria-pressed={filter === "staff"} onClick={() => setFilter("staff")}>앨러간 {staffCount.toLocaleString()}</button> : null}
              {staffPhotos ? <button type="button" aria-pressed={showingPersonal} onClick={() => setFilter("personal")}>
                원장님 사진 {staffPhotos.personal.length.toLocaleString()}
              </button> : null}
              {staffPhotos?.unassigned.length ? <button type="button" aria-pressed={showingUnassigned} onClick={() => setFilter("unassigned")}>
                미배정 {staffPhotos.unassigned.length.toLocaleString()}
              </button> : null}
          </div> : null}
          <h1>{mine ? <><span>{attendeeDisplayName}</span>{attendeeHonorific}의 사진</>
            : showingPersonal ? "원장님 사진" : showingUnassigned ? "미배정 사진" : "현장 사진"}</h1>
          <p className={styles.description}>{showingPersonal || showingUnassigned ? "앨러간 직원 계정에서만 보이는 화면입니다"
            : mine ? "본인에게 배정된 사진입니다." : "모든 참석자가 함께 보는 사진입니다"}</p>
          {!visible.length ? <p className={styles.empty}>{mine ? "아직 등록된 내 사진이 없습니다." : "아직 등록된 사진이 없습니다."}</p> : mine
            ? <>
              {solo.length ? <PhotoGrid photos={solo} kind="mine" canDownload={canDownload} onOpen={setActivePhoto}
                onDownload={(photo) => void download(photo)} downloading={Boolean(downloadStatus)} /> : null}
              {together.length ? <section className={`${styles.photoSection} ${styles.together}`}>
                <h2><span>함께 찍은 사진 <small className={styles.sectionCount}>{together.length.toLocaleString()}</small></span></h2>
                <PhotoGrid photos={together} kind="mine" canDownload={canDownload} onOpen={setActivePhoto}
                  onDownload={(photo) => void download(photo)} downloading={Boolean(downloadStatus)} />
              </section> : null}
            </>
            : showingPersonal ? staffPersonalSections.map(({ kind, label, photos }) =>
              <section className={styles.photoSection} key={kind}>
                <h2><span>{label} <small className={styles.sectionCount}>{photos.length.toLocaleString()}</small></span></h2>
                <PhotoGrid photos={photos} kind="mine" showKindBadge={false} canDownload={canDownload} onOpen={setActivePhoto}
                  onDownload={(photo) => void download(photo)} downloading={Boolean(downloadStatus)} />
              </section>) : showingUnassigned ? <PhotoGrid photos={visible} kind="mine" canDownload={canDownload} onOpen={setActivePhoto}
              onDownload={(photo) => void download(photo)} downloading={Boolean(downloadStatus)} />
            : sharedSections.map(({ kind, photos }) => <section className={styles.photoSection} key={kind}>
                <h2><span>{PERSON_SELECT_GALLERY_DISPLAY_LABELS[kind]} <small className={styles.sectionCount}>{photos.length.toLocaleString()}</small></span>
                  <span className={styles.sectionStatus}>{photos.some(canDownload)
                  ? "원본 다운로드 가능" : photos.some((photo) => photo.downloadable) ? "원본 보관 기간 종료" : "보기만 가능"}</span></h2>
                <PhotoGrid photos={photos} kind={kind === "group" ? "group" : "viewOnly"} canDownload={canDownload}
                  onOpen={setActivePhoto} onDownload={(photo) => void download(photo)} downloading={Boolean(downloadStatus)} />
              </section>)}
        </>)}
      </div>
      <GalleryFooter />
      {data && showBottomActions ? <div className={styles.bottomBar} ref={bottomActions}>
        {downloadStatus ? <p role="status">{downloadStatus}</p> : null}
        {downloadError ? <p className={styles.error} role="alert">{downloadError}</p> : null}
        {showDownloadAll ? <>
          {expiryDate && mineCount ? <p>{data.access.downloadAvailable ? `${expiryDate}까지 원본을 받을 수 있어요.` : "원본 보관 기간이 끝났습니다."}</p> : null}
          <button type="button" className={styles.primary} disabled={!mineCount || !data.access.downloadAvailable || Boolean(downloadStatus)}
            onClick={() => void download()}><ArrowDownToLine size={20} />원본 전체 다운로드 ({mineCount.toLocaleString()}장)</button>
        </> : null}
        {showStaffDownloadAll ? <button type="button" className={styles.primary} disabled={!data.access.group.downloadAvailable || Boolean(downloadStatus)}
          onClick={() => void download()}><ArrowDownToLine size={20} /> 행사 원본 전체 다운로드 ({staffPhotoCount.toLocaleString()}장)</button> : null}
        {showMineButton ? <button type="button" className={styles.primary} onClick={() => go("mine")}>
          내 사진 {mineCount.toLocaleString()}장 보기
        </button> : null}
      </div> : null}
      {activePhoto && visiblePreviews.some((photo) => photo.id === activePhoto) ? <GalleryLightbox photos={visiblePreviews} activeId={activePhoto}
        onChange={setActivePhoto} onClose={() => setActivePhoto(null)} canDownload={canDownload} staffPersonal={showingPersonal}
        onDownload={(photo) => { setActivePhoto(null); void download(photo); }} /> : null}
    </div>}
    {readyDownload ? <GallerySaveDialog download={readyDownload} inKakaoTalk={isKakaoTalkBrowser(navigator.userAgent)}
      onClose={() => setReadyDownload(null)} /> : null}
  </main>;
}
