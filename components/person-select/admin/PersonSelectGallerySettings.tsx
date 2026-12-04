/* eslint-disable @next/next/no-img-element -- Branding uploads are previewed from a signed URL. */
"use client";

import { Check, Clipboard, Download, ExternalLink, ImagePlus, Trash2, Upload, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";
import { readApiResponse } from "@/lib/http/apiResponse";
import type { PersonSelectAdminEvent } from "@/lib/person-select/adminData";
import { formatSeoulDeadline } from "@/lib/person-select/date";
import {
  DEFAULT_GALLERY_STAFF_LABEL, GALLERY_STAFF_LABEL_MAX_LENGTH, GALLERY_STAFF_PHOTO_ZONE, PERSON_SELECT_GALLERY_DISPLAY_LABELS,
  PERSON_SELECT_GALLERY_DISPLAY_KINDS, personSelectGallerySettings, type PersonSelectDeliveryMode,
  type PersonSelectGalleryPinMode,
} from "@/lib/person-select/gallery";
import type { PersonSelectGallerySetup } from "@/lib/person-select/gallerySetup";

type SavedSettings = Pick<PersonSelectAdminEvent,
  "delivery_mode" | "brand_settings" | "delivery_published_at" | "delivery_retention_days" | "staff_label_value" | "staff_pin_configured">;
type StepId = PersonSelectGallerySetup["steps"][number]["id"];
type Section = StepId | "mode";

const brandAssets = [
  { asset: "key-visual", key: "keyVisualUrl", label: "키비주얼" },
  { asset: "logo", key: "logoUrl", label: "로고" },
] as const;

const tabLabels: Record<StepId, string> = {
  branding: "화면",
  attendees: "명단·PIN",
  staff: "직원 PIN",
  photos: "사진",
  publish: "공개",
};

export type GallerySettingsDrawer = {
  onClose: () => void;
  initialStep?: "photos";
};

export function PersonSelectGallerySettings({ event, setup, uploadPanel, onOpenPinList, onSaved, onReload, drawer, projectTitleField, onSaveProjectTitle, onDeleteProject }: {
  event: PersonSelectAdminEvent;
  setup: PersonSelectGallerySetup | null;
  uploadPanel: ReactNode;
  onOpenPinList: () => void;
  onSaved: (settings: SavedSettings) => void;
  onReload: () => Promise<void>;
  drawer?: GallerySettingsDrawer;
  projectTitleField?: ReactNode;
  onSaveProjectTitle?: (title: string) => void;
  onDeleteProject?: () => void;
}) {
  const id = useId();
  const mode = event.delivery_mode ?? "review";
  const savedBrand = personSelectGallerySettings(event.brand_settings, event.slug);
  const [brand, setBrand] = useState(savedBrand);
  const [pinMode, setPinMode] = useState<PersonSelectGalleryPinMode>(savedBrand.pinMode ?? "random");
  const [days, setDays] = useState(String(event.delivery_retention_days ?? 30));
  const [staffLabel, setStaffLabel] = useState(event.staff_label_value ?? DEFAULT_GALLERY_STAFF_LABEL);
  const [issuedStaffPin, setIssuedStaffPin] = useState<string | null>(null);
  const [pending, setPending] = useState<Section | null>(null);
  const [feedback, setFeedback] = useState<{ section: Section; message: string; error?: boolean } | null>(null);
  const [roster, setRoster] = useState<File | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);
  const [selectedStep, setSelectedStep] = useState<StepId | null>(() =>
    drawer ? drawer.initialStep ?? setup?.steps.find((step) => !step.complete)?.id ?? "branding" : null);
  const [projectTitle, setProjectTitle] = useState(event.title);
  const scrollRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<HTMLButtonElement>(null);
  const isDrawer = Boolean(drawer);
  const firstIncomplete = setup?.steps.find((step) => !step.complete)?.id;
  const activeStep = selectedStep ?? firstIncomplete ?? "branding";
  const api = `/api/person-select/${event.id}/gallery`;
  const publicPath = `/e/${encodeURIComponent(event.slug)}`;
  const supportsStaff = event.staff_label_value !== undefined;
  const validDays = Number.isInteger(Number(days)) && Number(days) >= 1 && Number(days) <= 3650;
  const validLabel = Boolean(staffLabel.trim());
  const busy = pending !== null;
  const canSaveLabel = supportsStaff && validLabel && staffLabel.trim() !== event.staff_label_value;
  const canSaveDays = validDays && Number(days) !== (event.delivery_retention_days ?? 30);

  useEffect(() => {
    if (isDrawer) activeTabRef.current?.focus({ preventScroll: true });
  }, [isDrawer]);

  function run(section: Section, task: () => Promise<string>) {
    if (busy) return;
    if (section !== "mode") setSelectedStep((current) => current ?? section);
    setPending(section);
    setFeedback(null);
    void task().then((message) => setFeedback({ section, message })).catch((cause) => {
      setFeedback({ section, message: cause instanceof Error ? cause.message : "작업을 진행하지 못했습니다.", error: true });
    }).finally(() => setPending(null));
  }

  function sectionFeedback(section: Section) {
    if (pending === section) return <p className={styles.summary} role="status">{section === "mode" ? "전달 방식을 변경하고 있어요." : "처리하고 있어요."}</p>;
    if (feedback?.section !== section) return null;
    return <p className={feedback.error ? styles.warning : styles.result} role={feedback.error ? "alert" : "status"}>
      {feedback.message}
    </p>;
  }

  async function save(patch: Record<string, unknown>) {
    const response = await fetch(api, {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
    });
    const result = await readApiResponse<{ settings: SavedSettings; staffPin?: string }>(response, "갤러리 설정 저장");
    onSaved(result.settings);
    return result;
  }

  function changeMode(next: PersonSelectDeliveryMode) {
    if (busy || next === mode || !window.confirm(next === "gallery" ? "행사 갤러리로 전환할까요?" : "기존 검토형으로 전환할까요?")) return;
    run("mode", async () => {
      const { settings } = await save({ delivery_mode: next });
      const updatedBrand = personSelectGallerySettings(settings.brand_settings, event.slug);
      setBrand(updatedBrand);
      setPinMode(updatedBrand.pinMode ?? "random");
      setDays(String(settings.delivery_retention_days ?? 30));
      setStaffLabel(settings.staff_label_value ?? DEFAULT_GALLERY_STAFF_LABEL);
      setIssuedStaffPin(null);
      await onReload();
      return next === "gallery" ? "행사 갤러리로 전환했습니다." : "기존 검토형으로 전환했습니다.";
    });
  }

  function uploadAsset(asset: typeof brandAssets[number], file: File) {
    run("branding", async () => {
      const form = new FormData();
      form.set("asset", asset.asset);
      form.set("file", file);
      const response = await fetch(`${api}/branding`, { method: "POST", body: form });
      const { url } = await readApiResponse<{ url: string }>(response, "이미지 올리기");
      setBrand((previous) => ({ ...previous, [asset.key]: url }));
      return "이미지를 올렸습니다. 저장하면 참석자 화면에 적용됩니다.";
    });
  }

  function importAttendees(file: File) {
    run("attendees", async () => {
      if (pinMode !== (savedBrand.pinMode ?? "random")) await save({ brand_settings: { ...savedBrand, pinMode, staffCanDownloadPersonal: undefined } });
      const form = new FormData();
      form.set("file", file);
      const response = await fetch(`${api}/attendees`, { method: "POST", body: form });
      const result = await readApiResponse<{ added: number; existing: number }>(response, "참석자 등록");
      setRoster(null);
      setFileInputKey((value) => value + 1);
      await onReload();
      return `${result.added.toLocaleString()}명 등록 · 기존 ${result.existing.toLocaleString()}명`;
    });
  }

  function saveBranding() {
    run("branding", async () => {
      const { settings } = await save({ brand_settings: { ...brand, pinMode: savedBrand.pinMode, staffCanDownloadPersonal: undefined } });
      setBrand(personSelectGallerySettings(settings.brand_settings, event.slug));
      return "화면 브랜딩을 저장했습니다.";
    });
  }

  function saveStaffLabel() {
    run("staff", async () => {
      const { settings } = await save({ staff_label_value: staffLabel });
      setStaffLabel(settings.staff_label_value ?? staffLabel);
      return "직원 사진 라벨을 저장했습니다.";
    });
  }

  function saveRetention() {
    run("publish", async () => {
      await save({ delivery_retention_days: Number(days) });
      return "보관 기간을 저장했습니다.";
    });
  }

  function selectStep(step: StepId) {
    setSelectedStep(step);
    if (drawer) {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      return;
    }
    requestAnimationFrame(() => {
      const heading = document.getElementById(`${id}-${step}`);
      heading?.focus({ preventScroll: true });
      heading?.scrollIntoView({ block: "start", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    });
  }

  function handleTabKeys(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const steps = setup?.steps;
    if (!steps?.length) return;
    const offsets: Record<string, number> = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: steps.length - 1 };
    const offset = offsets[event.key];
    if (offset === undefined) return;
    event.preventDefault();
    const next = steps[(offset + steps.length) % steps.length].id;
    selectStep(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  }

  const modeField = <div className={styles.galleryMode}>
    <label className={styles.field}>전달 방식
      <select className={styles.select} value={mode} disabled={busy}
        onChange={(e) => changeMode(e.target.value === "gallery" ? "gallery" : "review")}>
        <option value="review">기존 검토형</option>
        <option value="gallery">행사 갤러리</option>
      </select>
    </label>
    {sectionFeedback("mode")}
  </div>;

  if (!setup) return <div className={styles.fieldFull}>{modeField}</div>;

  const sections: Record<StepId, ReactNode> = {
    branding: <>
      <div className={styles.galleryBrandAssets}>
        {brandAssets.map((asset) => <div key={asset.key} className={styles.field}>
          <span>{asset.label}</span>
          <div className={styles.galleryAssetPreview}>
            {brand[asset.key] ? <img src={brand[asset.key]} alt={asset.label} /> : <ImagePlus size={24} aria-hidden="true" />}
          </div>
          <div className={styles.galleryAssetActions}>
            <button type="button" className={styles.weak} disabled={busy}
              aria-label={`${asset.label} ${brand[asset.key] ? "바꾸기" : "올리기"}`}
              onClick={() => document.getElementById(`${id}-${asset.key}`)?.click()}>{brand[asset.key] ? "바꾸기" : "올리기"}</button>
            {brand[asset.key] ? <button type="button" className={styles.weak} disabled={busy} aria-label={`${asset.label} 지우기`}
              onClick={() => setBrand({ ...brand, [asset.key]: undefined })}>지우기</button> : null}
          </div>
          <input id={`${id}-${asset.key}`} type="file" hidden accept="image/jpeg,image/png,image/webp" disabled={busy}
            onChange={(e) => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (file) uploadAsset(asset, file); }} />
        </div>)}
      </div>
      <p className={styles.summary}>키비주얼을 올리면 로고·날짜·문구는 키비주얼만 표시됩니다</p>
      <div className={styles.galleryBrandFields}>
        <label className={styles.field}>행사 날짜
          <input className={styles.input} value={brand.eventDateText ?? ""} disabled={busy} maxLength={80}
            onChange={(e) => setBrand({ ...brand, eventDateText: e.target.value })} />
        </label>
        <label className={styles.field}>장소
          <input className={styles.input} value={brand.placeText ?? ""} disabled={busy} maxLength={80}
            onChange={(e) => setBrand({ ...brand, placeText: e.target.value })} />
        </label>
        <label className={`${styles.field} ${styles.fieldFull}`}>표지 문구
          <input className={styles.input} maxLength={200} value={brand.tagline ?? ""} disabled={busy}
            onChange={(e) => setBrand({ ...brand, tagline: e.target.value })} />
        </label>
        <label className={`${styles.field} ${styles.fieldFull}`}>
          <span>강조색</span>
          <span className={styles.galleryColorValue}>
            <input type="color" aria-label="강조색" className={styles.galleryColor} value={brand.accentColor ?? "#d9b8ff"} disabled={busy}
              onChange={(e) => setBrand({ ...brand, accentColor: e.target.value })} />
            <code>{(brand.accentColor ?? "#d9b8ff").toUpperCase()}</code>
          </span>
        </label>
      </div>
      <details className={styles.galleryBrandOptions}>
        <summary>추가 화면 설정</summary>
        <label className={styles.field}>하단 문구
          <input className={styles.input} value={brand.footerText ?? ""} disabled={busy} maxLength={160}
            onChange={(e) => setBrand({ ...brand, footerText: e.target.value })} />
        </label>
        <label className={styles.check}>
          <input type="checkbox" checked={brand.downloadWatermark === true} disabled={busy || !brand.logoUrl?.startsWith("/api/pick/")}
            onChange={(e) => setBrand({ ...brand, downloadWatermark: e.target.checked })} />
          {brand.logoUrl?.startsWith("/api/pick/") ? "다운로드 사진에 로고 워터마크 넣기" : "다운로드 워터마크에 사용할 로고를 먼저 올려 주세요."}
        </label>
        {drawer ? <div className={styles.galleryProjectOptions}>
          <label className={styles.field}>프로젝트명
            <input className={styles.input} value={projectTitle} disabled={busy} onChange={(e) => setProjectTitle(e.target.value)} />
          </label>
          <div className={styles.gallerySettingActions}>
            <button type="button" className={styles.secondary} disabled={busy || !projectTitle.trim() || projectTitle === event.title}
              onClick={() => onSaveProjectTitle?.(projectTitle)}>프로젝트명 저장</button>
          </div>
          {modeField}
          <div className={styles.gallerySettingActions}><button type="button" className={styles.danger} onClick={onDeleteProject}><Trash2 size={15} />프로젝트 삭제</button></div>
        </div> : null}
      </details>
      <div className={styles.gallerySettingActions}>
        {!drawer ? <button type="button" className={styles.secondary} disabled={busy} onClick={saveBranding}>저장</button> : null}
        {setup.steps.some((step) => step.id === "branding" && !step.complete)
          ? <p className={styles.summary}>키비주얼, 행사 날짜, 장소를 저장하면 이 단계가 완료됩니다.</p> : null}
      </div>
    </>,
    attendees: <>
      <div className={styles.formGrid}>
        <label className={styles.field}>PIN 생성 방식
          <select className={styles.select} value={pinMode} disabled={busy}
            onChange={(e) => setPinMode(e.target.value === "phone" ? "phone" : "random")}>
            <option value="phone">전화번호 뒷자리 4개</option>
            <option value="random">무작위 4자리</option>
          </select>
        </label>
        <label className={styles.field}>참석자 명단
          <input key={fileInputKey} type="file" className={styles.input} accept=".xlsx,.xls,.csv" disabled={busy}
            onChange={(e) => setRoster(e.target.files?.[0] ?? null)} />
        </label>
      </div>
      <p className={styles.summary}>엑셀 또는 CSV의 첫 줄에 이름, 병원명, 전화번호를 적어 주세요.</p>
      <div className={styles.gallerySettingActions}>
        {!drawer ? <button type="button" className={styles.secondary} disabled={busy || !roster}
          onClick={() => { if (roster) importAttendees(roster); }}><Upload size={14} />명단 등록</button> : null}
        <button type="button" className={styles.secondary} disabled={busy || setup.attendeeCount === 0}
          onClick={onOpenPinList}>PIN 목록 보기</button>
        {setup.attendeeCount > 0 ? <a className={styles.secondary} href={`${api}/attendees`} download="attendee-pins.csv">
          <Download size={14} />이름·PIN CSV
        </a> : null}
        <strong>{setup.attendeeCount.toLocaleString()}명 등록</strong>
      </div>
    </>,
    staff: supportsStaff ? <>
      <label className={styles.field}>직원 사진 XMP 라벨
        <input className={styles.input} value={staffLabel} disabled={busy} maxLength={GALLERY_STAFF_LABEL_MAX_LENGTH}
          onChange={(e) => setStaffLabel(e.target.value)} />
      </label>
      <p className={styles.summary}>이름 칸에 ‘앨러간’과 공용 PIN을 입력해 입장합니다. 라벨 값은 다음 업로드부터 적용됩니다.</p>
      <label className={styles.check}>
        <input type="checkbox" checked={savedBrand.staffCanDownloadPersonal === true} disabled={busy} onChange={(e) => {
          const checked = e.currentTarget.checked;
          run("staff", async () => {
            await save({ staff_can_download_personal: checked });
            return "직원 원본 다운로드 설정을 저장했습니다.";
          });
        }} />
        직원이 원장님 개인 사진 원본도 받을 수 있음
      </label>
      <div className={styles.gallerySettingActions}>
        {!drawer ? <button type="button" className={styles.secondary} disabled={busy || !canSaveLabel}
          onClick={saveStaffLabel}>라벨 저장</button> : null}
        <button type="button" className={styles.secondary} disabled={busy || !validLabel}
          onClick={() => run("staff", async () => {
            const { settings, staffPin } = await save({ generate_staff_pin: true, staff_label_value: staffLabel });
            setStaffLabel(settings.staff_label_value ?? staffLabel);
            setIssuedStaffPin(staffPin ?? null);
            return "직원 공용 PIN을 발급했습니다.";
          })}>{event.staff_pin_configured ? "공용 PIN 재발급" : "공용 PIN 발급"}</button>
        {issuedStaffPin ? <><output aria-label="새 직원 PIN"><strong>{issuedStaffPin}</strong></output>
          <button type="button" className={styles.secondary} disabled={busy}
            onClick={() => run("staff", async () => {
              await navigator.clipboard.writeText(issuedStaffPin);
              return "직원 PIN을 복사했습니다.";
            })}><Clipboard size={14} />PIN 복사</button></> : null}
      </div>
    </> : <p className={styles.summary}>직원 PIN을 발급하려면 행사 갤러리 V2 마이그레이션이 필요합니다.</p>,
    photos: <>
      <p className={styles.summary}><strong>등록 사진 {setup.photoCount.toLocaleString()}장</strong></p>
      <dl className={styles.galleryPhotoCounts}>
        {PERSON_SELECT_GALLERY_DISPLAY_KINDS.filter((kind) => kind !== GALLERY_STAFF_PHOTO_ZONE || setup.displayPhotoCounts[kind] > 0).map((kind) => <div key={kind}>
          <dt>{PERSON_SELECT_GALLERY_DISPLAY_LABELS[kind]}</dt><dd>{setup.displayPhotoCounts[kind].toLocaleString()}장</dd>
        </div>)}
      </dl>
      {uploadPanel}
    </>,
    publish: <>
      <div className={styles.gallerySettingActions}>
        <a className={styles.secondary} href={`${publicPath}?preview=1`} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={14} />참석자 화면 미리보기
        </a>
      </div>
      <div className={styles.formGrid}>
        <label className={styles.field}>보관 기간(일)
          <input type="number" min={1} max={3650} className={styles.input} value={days} disabled={busy}
            onChange={(e) => setDays(e.target.value)} />
        </label>
        <div className={styles.field}>
          <span>참석자 주소</span>
          <div className={styles.galleryLink}><code>{publicPath}</code>
            <button type="button" className={styles.secondary} disabled={busy} onClick={() => run("publish", async () => {
              await navigator.clipboard.writeText(new URL(publicPath, window.location.origin).href);
              return "참석자 주소를 복사했습니다.";
            })}><Clipboard size={14} />복사</button>
          </div>
        </div>
      </div>
      <p className={styles.summary}>
        {event.delivery_published_at ? `공개일 ${formatSeoulDeadline(event.delivery_published_at)} · ` : ""}보관 기간은 공개일부터 계산합니다.
      </p>
      {!event.delivery_published_at && setup.missing.length > 0 ? <p className={styles.notice} id={`${id}-missing`}>
        공개하려면 {setup.missing.join(", ")} 단계를 완료해 주세요.
      </p> : null}
      {!validDays ? <p className={styles.summary}>보관 기간을 1~3650일로 입력해 주세요.</p> : null}
      <div className={styles.gallerySettingActions}>
        {!drawer ? <button type="button" className={styles.secondary} disabled={busy || !canSaveDays}
          onClick={saveRetention}>보관 기간 저장</button> : null}
        {!event.delivery_published_at ? <button type="button" className={styles.secondary}
          aria-describedby={setup.missing.length > 0 ? `${id}-missing` : undefined} disabled={busy || !validDays || setup.missing.length > 0}
          onClick={() => run("publish", async () => {
            await save({ publish: true, delivery_retention_days: Number(days) });
            return "행사 갤러리를 공개했습니다.";
          })}>갤러리 공개</button> : null}
      </div>
    </>,
  };

  if (drawer) {
    const saveAction = {
      branding: saveBranding,
      attendees: roster ? () => importAttendees(roster) : undefined,
      staff: canSaveLabel ? saveStaffLabel : undefined,
      photos: undefined,
      publish: canSaveDays ? saveRetention : undefined,
    }[activeStep];

    return <div className={styles.gallerySettingsDrawer}>
      <header className={styles.galleryDrawerHeader}>
        <h2>행사 설정</h2>
        <button type="button" className={styles.weak} aria-label="행사 설정 닫기" onClick={drawer.onClose}><X size={18} /></button>
      </header>
      <div className={styles.galleryDrawerTabs} role="tablist" aria-label="행사 설정 단계">
        {setup.steps.map((step, index) => <button key={step.id} type="button" role="tab" id={`${id}-tab-${step.id}`}
          ref={activeStep === step.id ? activeTabRef : null}
          aria-controls={`${id}-${step.id}`} aria-selected={activeStep === step.id} tabIndex={activeStep === step.id ? 0 : -1}
          onClick={() => selectStep(step.id)} onKeyDown={(event) => handleTabKeys(event, index)}>
          {step.complete ? <Check size={13} aria-label="완료" /> : null}{tabLabels[step.id]}
        </button>)}
      </div>
      <div className={styles.galleryDrawerScroll} ref={scrollRef}>
        {setup.steps.map((step) => <section key={step.id} className={styles.galleryStepContent} role="tabpanel"
          id={`${id}-${step.id}`} aria-labelledby={`${id}-tab-${step.id}`} hidden={activeStep !== step.id}>
          {sections[step.id]}
          {sectionFeedback(step.id)}
        </section>)}
      </div>
      <footer className={styles.galleryDrawerFooter}>
        <span>{setup.completedCount}단계 완료</span>
        <button type="button" className={styles.secondary} onClick={drawer.onClose}>취소</button>
        <button type="button" className={styles.gallerySaveButton} disabled={busy || !saveAction} onClick={saveAction}>저장</button>
      </footer>
    </div>;
  }

  const stepSummaries: Record<StepId, string> = {
    branding: savedBrand.keyVisualUrl ? [savedBrand.eventDateText, savedBrand.placeText].filter(Boolean).join(" · ") : "키비주얼, 로고, 날짜와 장소를 설정합니다.",
    attendees: `${setup.attendeeCount.toLocaleString()}명 등록 · ${savedBrand.pinMode === "phone" ? "전화번호 뒷자리 4개" : "무작위 PIN 4자리"}`,
    staff: event.staff_pin_configured ? "공용 PIN 발급됨" : "앨러간 직원용 공용 PIN을 발급합니다.",
    photos: setup.photoCount ? `${setup.photoCount.toLocaleString()}장 등록` : "포토존·스케치가 들어 있는 상위 폴더를 선택합니다.",
    publish: event.delivery_published_at ? "공개 중" : `갤러리 공개 전 · 보관 기간 ${event.delivery_retention_days ?? 30}일`,
  };

  return <div className={`${styles.fieldFull} ${styles.gallerySettings}`}>
    <div className={styles.galleryWizardProject}>{projectTitleField}{modeField}</div>
    <nav aria-label="갤러리 설정 진행">
      <ol className={styles.galleryChecklist}>
        {setup.steps.map((step, index) => <li key={step.id}>
          <button type="button" data-complete={step.complete} aria-current={activeStep === step.id ? "step" : undefined}
            onClick={() => selectStep(step.id)}>
            <span className={styles.galleryStepNumber} aria-hidden="true">{step.complete ? <Check size={13} /> : index + 1}</span>
            <span>{step.label}<small>{step.complete ? "완료" : firstIncomplete === step.id ? "지금 할 차례" : "대기"}</small></span>
          </button>
        </li>)}
      </ol>
    </nav>
    {setup.steps.map((step, index) => <section key={step.id} className={styles.galleryStep} data-active={activeStep === step.id} aria-labelledby={`${id}-${step.id}`}>
      <div className={styles.galleryStepHeader}>
        <span className={styles.galleryStepNumber} aria-hidden="true">{step.complete ? <Check size={13} /> : index + 1}</span>
        <div>
          <h3 id={`${id}-${step.id}`} tabIndex={-1}>{step.label}</h3>
          {stepSummaries[step.id] ? <p className={styles.summary}>{stepSummaries[step.id]}</p> : null}
        </div>
        {activeStep !== step.id ? <div className={styles.gallerySettingActions}>
          {step.id === "attendees" && setup.attendeeCount > 0 ? <button type="button" className={styles.secondary} onClick={onOpenPinList}>PIN 목록 보기</button> : null}
          <button type="button" className={styles.secondary} aria-label={`${step.label} ${step.complete ? "수정" : "열기"}`}
            onClick={() => selectStep(step.id)}>{step.complete ? "수정" : "열기"}</button>
        </div> : null}
      </div>
      <div className={styles.galleryStepContent} hidden={activeStep !== step.id}>
        {sections[step.id]}
        {sectionFeedback(step.id)}
      </div>
    </section>)}
  </div>;
}
