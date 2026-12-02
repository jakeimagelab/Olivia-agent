/* eslint-disable @next/next/no-img-element -- Branding uploads are previewed from a signed URL. */
"use client";

import { Clipboard, Download, Upload } from "lucide-react";
import { useState } from "react";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";
import { readApiResponse } from "@/lib/http/apiResponse";
import { formatSeoulDeadline } from "@/lib/person-select/date";
import { DEFAULT_GALLERY_STAFF_LABEL, GALLERY_STAFF_LABEL_MAX_LENGTH, personSelectGallerySettings, type PersonSelectDeliveryMode, type PersonSelectGallerySettings as BrandSettings } from "@/lib/person-select/gallery";
import type { PersonSelectAdminData } from "@/lib/person-select/adminData";

type AdminEvent = PersonSelectAdminData["event"];
type SavedSettings = Pick<AdminEvent, "delivery_mode" | "brand_settings" | "delivery_published_at" | "delivery_retention_days" | "staff_label_value" | "staff_pin_configured">;

const brandingText = [
  ["eventDateText", "행사 날짜"],
  ["placeText", "장소"],
  ["footerText", "하단 문구"],
] as const;

export function PersonSelectGallerySettings({ event, onSaved, onReload }: {
  event: AdminEvent;
  onSaved: (settings: SavedSettings) => void;
  onReload: () => Promise<void>;
}) {
  const savedMode = event.delivery_mode ?? "review";
  const savedBrand = personSelectGallerySettings(event.brand_settings, event.slug);
  const [mode, setMode] = useState<PersonSelectDeliveryMode>(savedMode);
  const [brand, setBrand] = useState<BrandSettings>(savedBrand);
  const [days, setDays] = useState(String(event.delivery_retention_days ?? 30));
  const [staffLabel, setStaffLabel] = useState(event.staff_label_value ?? DEFAULT_GALLERY_STAFF_LABEL);
  const [issuedStaffPin, setIssuedStaffPin] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [roster, setRoster] = useState<File | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);
  const api = `/api/person-select/${event.id}/gallery`;
  const publicPath = `/e/${encodeURIComponent(event.slug)}`;
  const gallery = savedMode === "gallery" && mode === savedMode;
  const supportsStaff = event.staff_label_value !== undefined;
  const validDays = Number.isInteger(Number(days)) && Number(days) >= 1 && Number(days) <= 3650;
  const canSave = validDays && (!supportsStaff || Boolean(staffLabel.trim()));

  function run(task: () => Promise<string>) {
    setBusy(true);
    setStatus("");
    setError("");
    void task().then(setStatus).catch((cause) => {
      setError(cause instanceof Error ? cause.message : "작업을 진행하지 못했습니다.");
    }).finally(() => setBusy(false));
  }

  async function save(publish = false) {
    const response = await fetch(api, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(mode !== savedMode ? { delivery_mode: mode }
        : { brand_settings: brand, delivery_retention_days: Number(days),
          ...(supportsStaff ? { staff_label_value: staffLabel } : {}), ...(publish ? { publish: true } : {}) }),
    });
    const { settings } = await readApiResponse<{ settings: SavedSettings }>(response, "갤러리 설정 저장");
    if (mode !== savedMode && mode === "gallery") {
      setBrand(personSelectGallerySettings(settings.brand_settings, event.slug));
      setDays(String(settings.delivery_retention_days ?? 30));
    }
    if (settings.staff_label_value !== undefined) setStaffLabel(settings.staff_label_value);
    onSaved(settings);
    if (mode !== savedMode) await onReload();
    return publish ? "행사 갤러리를 공개했습니다." : "설정을 저장했습니다.";
  }

  async function issueStaffPin() {
    const response = await fetch(api, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ generate_staff_pin: true }),
    });
    const { settings, staffPin } = await readApiResponse<{ settings: SavedSettings; staffPin: string }>(response, "직원 PIN 발급");
    setIssuedStaffPin(staffPin);
    onSaved(settings);
    return "직원 공용 PIN을 발급했습니다.";
  }

  function uploadAsset(asset: "logo" | "key-visual", file: File) {
    run(async () => {
      const form = new FormData();
      form.set("asset", asset);
      form.set("file", file);
      const response = await fetch(`${api}/branding`, { method: "POST", body: form });
      const body = await readApiResponse<{ url: string }>(response, "이미지 올리기");
      setBrand((previous) => ({ ...previous, [asset === "logo" ? "logoUrl" : "keyVisualUrl"]: body.url }));
      return "이미지를 올렸습니다. 설정 저장을 누르면 갤러리에 적용됩니다.";
    });
  }

  function importAttendees(file: File) {
    run(async () => {
      const form = new FormData();
      form.set("file", file);
      const response = await fetch(`${api}/attendees`, { method: "POST", body: form });
      const result = await readApiResponse<{ added: number; existing: number }>(response, "참석자 등록");
      setRoster(null);
      setFileInputKey((value) => value + 1);
      await onReload();
      return `참석자 ${result.added}명 등록 · 기존 ${result.existing}명`;
    });
  }

  return <div className={`${styles.fieldFull} ${styles.gallerySettings}`}>
    <div className={styles.formGrid}>
      <label className={styles.field}>전달 방식
        <select className={styles.select} value={mode} disabled={busy}
          onChange={(e) => setMode(e.target.value === "gallery" ? "gallery" : "review")}>
          <option value="review">기존 검토형</option>
          <option value="gallery">행사 갤러리</option>
        </select>
      </label>
      {mode !== savedMode ? <div className={styles.gallerySettingActions}>
        <button type="button" className={styles.secondary} disabled={busy} onClick={() => run(save)}>전달 방식 저장</button>
      </div> : null}
    </div>
    {gallery ? <>
      <div className={styles.gallerySettingSection}>
        <h3>공개 · 보관 기간</h3>
        <div className={styles.formGrid}>
          <label className={styles.field}>보관 기간(일)
            <input type="number" min={1} max={3650} className={styles.input} value={days} disabled={busy} onChange={(e) => setDays(e.target.value)} />
          </label>
          <div className={styles.field}>
            <span>참석자 주소</span>
            <div className={styles.galleryLink}><code>{publicPath}</code>
              <button type="button" className={styles.secondary} disabled={busy}
                onClick={() => run(async () => { await navigator.clipboard.writeText(new URL(publicPath, window.location.origin).href); return "참석자 주소를 복사했습니다."; })}>
                <Clipboard size={14} />주소 복사
              </button>
            </div>
          </div>
        </div>
        <p className={styles.summary}>{event.delivery_published_at ? `공개일 ${formatSeoulDeadline(event.delivery_published_at)}` : "공개를 누르면 참석자가 본인 확인 후 사진을 볼 수 있습니다. 보관 기간은 공개일부터 계산합니다."}</p>
      </div>
      <div className={styles.gallerySettingSection}>
        <h3>화면 브랜딩</h3>
        <div className={styles.formGrid}>
          {(["logo", "key-visual"] as const).map((asset) => {
            const url = asset === "logo" ? brand.logoUrl : brand.keyVisualUrl;
            const label = asset === "logo" ? "로고 이미지" : "키비주얼 이미지";
            return <div key={asset} className={styles.field}>
              <label htmlFor={`gallery-brand-${asset}`}>{label}</label>
              {url ? <div className={styles.galleryAssetPreview}><img src={url} alt={label} />
                <button type="button" className={styles.weak} disabled={busy}
                  onClick={() => setBrand((previous) => ({ ...previous, [asset === "logo" ? "logoUrl" : "keyVisualUrl"]: undefined }))}>이미지 지우기</button>
              </div> : null}
              <input id={`gallery-brand-${asset}`} type="file" className={styles.input} accept="image/jpeg,image/png,image/webp" disabled={busy}
                onChange={(e) => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (file) uploadAsset(asset, file); }} />
            </div>;
          })}
          <label className={`${styles.field} ${styles.fieldFull}`}>표지 문구
            <textarea className={styles.input} rows={2} maxLength={200} value={brand.tagline ?? ""} disabled={busy}
              onChange={(e) => setBrand({ ...brand, tagline: e.target.value })} />
          </label>
          {brandingText.map(([key, label]) => <label className={styles.field} key={key}>{label}
            <input className={styles.input} value={brand[key] ?? ""} disabled={busy} maxLength={key === "footerText" ? 160 : 80}
              onChange={(e) => setBrand({ ...brand, [key]: e.target.value })} />
          </label>)}
          <label className={styles.field}>강조색
            <input type="color" className={styles.galleryColor} value={brand.accentColor ?? "#d9b8ff"} disabled={busy}
              onChange={(e) => setBrand({ ...brand, accentColor: e.target.value })} />
          </label>
          <label className={`${styles.check} ${styles.fieldFull}`}>
            <input type="checkbox" checked={brand.previewWatermark === true} disabled={busy}
              onChange={(e) => setBrand({ ...brand, previewWatermark: e.target.checked })} /> 미리보기 워터마크 설정
          </label>
        </div>
      </div>
      <div className={styles.gallerySettingSection}>
        <h3>참석자 일괄 등록</h3>
        <div className={styles.formGrid}>
          <label className={styles.field}>PIN 생성 방식
            <select className={styles.select} value={brand.pinMode ?? "random"} disabled={busy}
              onChange={(e) => setBrand({ ...brand, pinMode: e.target.value === "phone" ? "phone" : "random" })}>
              <option value="phone">전화번호 뒷자리 4개</option>
              <option value="random">무작위 4자리</option>
            </select>
          </label>
          <label className={styles.field}>참석자 명단
            <input key={fileInputKey} type="file" className={styles.input} accept=".xlsx,.xls,.csv" disabled={busy}
              onChange={(e) => setRoster(e.target.files?.[0] ?? null)} />
          </label>
        </div>
        <p className={styles.summary}>{savedBrand.pinMode !== brand.pinMode
          ? "PIN 생성 방식을 저장한 뒤 등록해 주세요."
          : "엑셀 또는 CSV의 첫 줄에 이름, 병원명, 전화번호를 적어 주세요."}</p>
        <div className={styles.gallerySettingActions}>
          <button type="button" className={styles.secondary} disabled={busy || !roster || savedBrand.pinMode !== brand.pinMode}
            onClick={() => { if (roster) importAttendees(roster); }}><Upload size={14} />명단 등록</button>
          <a className={styles.secondary} href={`${api}/attendees`} download="attendee-pins.csv"><Download size={14} />이름·PIN CSV</a>
        </div>
      </div>
      {supportsStaff ? <div className={styles.gallerySettingSection}>
        <h3>앨러간 직원</h3>
        <label className={styles.field}>직원 사진 XMP 라벨
          <input className={styles.input} value={staffLabel} disabled={busy} maxLength={GALLERY_STAFF_LABEL_MAX_LENGTH}
            onChange={(event) => setStaffLabel(event.target.value)} />
        </label>
        <p className={styles.summary}>직원은 이름 칸에 앨러간을 입력하고 공용 PIN으로 입장합니다. 라벨 값은 다음 업로드부터 적용됩니다.</p>
        <div className={styles.gallerySettingActions}>
          <button type="button" className={styles.secondary} disabled={busy} onClick={() => run(issueStaffPin)}>
            {event.staff_pin_configured ? "직원 PIN 재발급" : "직원 PIN 생성"}
          </button>
          {issuedStaffPin ? <><output aria-label="새 직원 PIN"><strong>{issuedStaffPin}</strong></output>
            <button type="button" className={styles.secondary} disabled={busy}
              onClick={() => run(async () => { await navigator.clipboard.writeText(issuedStaffPin); return "직원 PIN을 복사했습니다."; })}>
              <Clipboard size={14} />PIN 복사
            </button></> : null}
        </div>
        {event.staff_pin_configured ? <p className={styles.summary}>재발급하면 직원은 새 PIN으로 다시 입장해야 합니다.</p> : null}
      </div> : null}
      <div className={styles.formActions}>
        <button type="button" className={styles.secondary} disabled={busy || !canSave} onClick={() => run(save)}>갤러리 설정 저장</button>
        {!event.delivery_published_at ? <button type="button" className={styles.primary} disabled={busy || !canSave}
          onClick={() => run(() => save(true))}>갤러리 공개</button> : null}
      </div>
    </> : null}
    {status ? <p className={styles.result} role="status">{status}</p> : null}
    {error ? <p className={styles.warning} role="alert">{error}</p> : null}
  </div>;
}
