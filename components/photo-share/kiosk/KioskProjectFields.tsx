"use client";

import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";
import {
  KIOSK_BRAND_COLOR, KIOSK_GRID_LIMIT, KIOSK_IMAGE_LIMIT, kioskGridSettings, kioskMediaUrl,
  type KioskGridSettings, type KioskProject,
} from "@/lib/photo-share/kiosk/types";
import adminStyles from "./KioskAdmin.module.css";
import css from "./KioskProjectFields.module.css";

const slugPattern = "[a-z0-9]+(?:-[a-z0-9]+)*";
const imageTypes = ["image/jpeg", "image/png", "image/webp"];
const imageAccept = imageTypes.join(",");

type ImageDraft = {
  files: FileList | null;
  removeAssetId: string | null;
};

const unchangedImage: ImageDraft = { files: null, removeAssetId: null };
const projectImages = {
  logo: { label: "로고 이미지", field: "logo", column: "logo_asset_id" },
  background: { label: "배경 이미지", field: "grid_background", column: "grid_background_asset_id" },
  "landscape-background": {
    label: "가로 배경 이미지",
    field: "grid_landscape_background",
    column: "grid_landscape_background_asset_id",
  },
} as const;

function draftFileSize(draft: ImageDraft) {
  return draft.files?.item(0)?.size ?? 0;
}

function normalizedHex(value: string) {
  return /^#?[0-9a-f]{6}$/i.test(value) ? "#" + value.replace(/^#/, "").toUpperCase() : null;
}

function useImagePreview(file: File | null) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) {
      setUrl(null);
      return;
    }
    const preview = URL.createObjectURL(file);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [file]);
  return url;
}

function ImageEditor({ kind, project, draft, otherFileSize, onChange }: {
  kind: keyof typeof projectImages;
  project: KioskProject;
  draft: ImageDraft;
  otherFileSize: number;
  onChange: (value: ImageDraft) => void;
}) {
  const logo = kind === "logo";
  const landscape = kind === "landscape-background";
  const { label, field, column } = projectImages[kind];
  const savedAssetId = project[column];
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const file = draft.files?.item(0) ?? null;
  const preview = useImagePreview(file);
  const savedUrl = savedAssetId && !draft.removeAssetId ? kioskMediaUrl(project.slug, kind, savedAssetId) : null;
  const src = file ? preview : savedUrl;

  function selectImage(event: ChangeEvent<HTMLInputElement>) {
    const target = event.currentTarget;
    const selectedFile = target.files?.item(0);
    const validFormat = selectedFile && (imageTypes.includes(selectedFile.type)
      || (!selectedFile.type && /\.(?:jpe?g|png|webp)$/i.test(selectedFile.name)));
    if (selectedFile && (!validFormat || !selectedFile.size || selectedFile.size + otherFileSize > KIOSK_IMAGE_LIMIT)) {
      setError(!validFormat || !selectedFile.size
        ? "JPG, PNG 또는 WebP 이미지를 올려 주세요."
        : "로고와 배경 이미지의 합계는 4MB 이하여야 합니다.");
      if (draft.files) target.files = draft.files;
      else target.value = "";
      return;
    }
    setError("");
    if (selectedFile) onChange({ files: target.files, removeAssetId: null });
    else if (draft.files) target.files = draft.files;
  }

  function clearImage(removeAssetId: string | null) {
    if (input.current) input.current.value = "";
    setError("");
    onChange({ files: null, removeAssetId });
  }

  return (
    <div className={css.field}>
      <span className={css.fieldTitle}>{label}</span>
      <input ref={input} name={field} type="file" accept={imageAccept} aria-label={label + " 파일"} hidden onChange={selectImage} />
      {draft.removeAssetId && <input type="hidden" name={"remove_" + field} value={draft.removeAssetId} />}
      <div className={css.imageRow} data-background={!logo || undefined}>
        {src && (
          /* The saved project images are served by the kiosk media API. */
          /* eslint-disable-next-line @next/next/no-img-element */
          <img className={logo ? css.logoPreview : css.backgroundPreview} data-landscape={landscape || undefined}
            src={src} loading={file ? "eager" : "lazy"} alt={(file ? "선택한 " : "현재 ") + label} />
        )}
        <div className={css.imageControls}>
          <div className={css.imageActions}>
            <button className={css.secondary} type="button" aria-label={label + " 변경"}
              onClick={() => input.current?.click()}>{src ? "변경" : "이미지 선택"}</button>
            {src && <button className={css.remove} type="button" aria-label={label + " 삭제"}
              onClick={() => clearImage(savedAssetId ?? null)}>삭제</button>}
            {(file || draft.removeAssetId) && <button className={css.secondary} type="button" aria-label={label + " 되돌리기"}
              onClick={() => clearImage(null)}>되돌리기</button>}
          </div>
          {kind === "background" && <span className={css.hint}>세로 1024 × 1366 권장 · 로고와 배경 합계 4MB 이하</span>}
        </div>
      </div>
      {landscape && <span className={css.hint}>피날레용 1920 × 1080 권장. 비워 두면 세로 배경을 사용합니다.</span>}
      {draft.removeAssetId && <span className={css.hint} role="status">설정을 저장하면 이미지가 삭제됩니다.</span>}
      {error && <span className={css.error} role="alert">{error}</span>}
    </div>
  );
}

function FeatureSwitch({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <label className={css.featureRow}>
      <span className={css.featureText}>
        <span className={css.fieldTitle}>{label}</span>
        <span className={css.hint}>{hint}</span>
      </span>
      <span className={css.switch}>
        {children}
        <span className={css.track} aria-hidden="true" />
      </span>
    </label>
  );
}

const textFields = [
  { name: "title", label: "프로젝트명", maxLength: 120, required: true, placeholder: "IHCF 현장 키오스크" },
  { name: "event_name", label: "행사명", maxLength: 150, required: true, hint: "대기화면 맨 위에 표시돼요" },
  { name: "event_datetime", label: "행사 일시", maxLength: 100, placeholder: "2026년 12월 14일 월요일" },
  { name: "venue", label: "장소", maxLength: 150, placeholder: "JW메리어트호텔 그랜드볼룸" },
] as const;

type TextFieldName = typeof textFields[number]["name"];

function projectText(project?: KioskProject): Record<TextFieldName, string> {
  return {
    title: project?.title ?? "",
    event_name: project?.event_name ?? "",
    event_datetime: project?.event_datetime ?? "",
    venue: project?.venue ?? "",
  };
}

const gridSizeFields = [
  { name: "grid_columns", label: "열 수" },
  { name: "grid_rows", label: "행 수" },
] as const;

const gridCenterFields = [
  { name: "grid_center_column", label: "시작 열" },
  { name: "grid_center_row", label: "시작 행" },
  { name: "grid_center_width", label: "너비(칸)" },
  { name: "grid_center_height", label: "높이(칸)" },
] as const;

const gridNumberFields = [...gridSizeFields, ...gridCenterFields];
type GridNumberField = typeof gridNumberFields[number];

function gridNumberDraft(grid: KioskGridSettings) {
  return Object.fromEntries(gridNumberFields.map(({ name }) => [name, String(grid[name])])) as Record<GridNumberField["name"], string>;
}

export default function KioskProjectFields({ project, onDirtyChange }: {
  project?: KioskProject;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [text, setText] = useState(() => projectText(project));
  const [brandHex, setBrandHex] = useState(project?.brand_color ?? KIOSK_BRAND_COLOR);
  const [gridEnabled, setGridEnabled] = useState(project?.grid_mode_enabled ?? false);
  const [searchEnabled, setSearchEnabled] = useState(project?.search_enabled ?? true);
  const [mailEnabled, setMailEnabled] = useState(project?.mail_request_enabled ?? true);
  const [slogan, setSlogan] = useState(project?.grid_slogan ?? "");
  const savedGrid = kioskGridSettings(project ?? {});
  const [gridNumbers, setGridNumbers] = useState(() => gridNumberDraft(savedGrid));
  const [gridTheme, setGridTheme] = useState(savedGrid.grid_theme);
  const [photoEnlarge, setPhotoEnlarge] = useState(savedGrid.photo_enlarge_enabled);
  const [photoQr, setPhotoQr] = useState(savedGrid.photo_qr_enabled);
  const [logo, setLogo] = useState(unchangedImage);
  const [background, setBackground] = useState(unchangedImage);
  const [landscapeBackground, setLandscapeBackground] = useState(unchangedImage);
  const baseline = projectText(project);
  const brandColor = normalizedHex(brandHex);
  const originalColor = normalizedHex(project?.brand_color ?? KIOSK_BRAND_COLOR);
  const gridDirty = gridNumberFields.some(({ name }) => gridNumbers[name] !== String(savedGrid[name]))
    || gridTheme !== savedGrid.grid_theme
    || photoEnlarge !== savedGrid.photo_enlarge_enabled
    || photoQr !== savedGrid.photo_qr_enabled;
  const dirty = Boolean(project && (
    textFields.some(({ name }) => text[name].trim() !== baseline[name])
    || brandColor !== originalColor
    || gridEnabled !== Boolean(project.grid_mode_enabled)
    || searchEnabled !== project.search_enabled
    || mailEnabled !== project.mail_request_enabled
    || logo.files || logo.removeAssetId
    || (gridEnabled && (gridDirty || slogan.trim() !== (project.grid_slogan ?? "")
      || background.files || background.removeAssetId || landscapeBackground.files || landscapeBackground.removeAssetId))
  ));

  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  const fieldClass = project ? css.field : styles.field;
  const inputClass = project ? css.input : styles.input;
  const eventNamePlaceholder = gridEnabled ? "Metanet Executive Year-End Party 2026" : "IHCF 2026 정기총회 및 송년의 밤";

  function renderTextField(item: typeof textFields[number]) {
    return (
      <label key={item.name} className={fieldClass}>
        <span className={project ? css.fieldTitle : undefined}>{item.label}</span>
        {project && "hint" in item && <span className={css.hint}>{item.hint}</span>}
        <input name={item.name} className={inputClass} value={text[item.name]}
          placeholder={"placeholder" in item ? item.placeholder : eventNamePlaceholder}
          required={"required" in item} maxLength={item.maxLength}
          onChange={(event) => setText((current) => ({ ...current, [item.name]: event.target.value }))} />
      </label>
    );
  }

  const colorPicker = (
    <input type="color" name={project ? undefined : "brand_color"} aria-label="브랜드 색상 선택"
      className={project ? css.colorPicker : styles.input}
      value={brandColor ?? originalColor ?? KIOSK_BRAND_COLOR}
      onChange={(event) => setBrandHex(event.currentTarget.value.toUpperCase())} />
  );
  const gridSwitch = (
    <>
      <input type="hidden" name="grid_mode_enabled" value="false" />
      <input type="checkbox" role="switch" aria-label="그리드 대기화면 사용" name="grid_mode_enabled" value="true"
        checked={gridEnabled} onChange={(event) => setGridEnabled(event.currentTarget.checked)} />
    </>
  );
  const showFeatureSwitches = Boolean(project) || gridEnabled;
  const searchSwitch = (
    <>
      <input type="hidden" name="search_enabled" value="false" disabled={!showFeatureSwitches} />
      <input type="checkbox" role="switch" aria-label="이름 검색 사용" name="search_enabled" value="true"
        checked={searchEnabled} disabled={!showFeatureSwitches} onChange={(event) => setSearchEnabled(event.currentTarget.checked)} />
    </>
  );
  const mailSwitch = (
    <>
      <input type="hidden" name="mail_request_enabled" value={String(mailEnabled)} disabled={!showFeatureSwitches} />
      <input type="checkbox" role="switch" aria-label="메일요청 사용" checked={mailEnabled && !gridEnabled} disabled={gridEnabled || !showFeatureSwitches}
        onChange={(event) => setMailEnabled(event.currentTarget.checked)} />
    </>
  );
  const photoEnlargeSwitch = (
    <>
      <input type="hidden" name="photo_enlarge_enabled" value={String(photoEnlarge)} />
      <input type="checkbox" role="switch" aria-label="사진 확대 사용" checked={photoEnlarge}
        onChange={(event) => setPhotoEnlarge(event.currentTarget.checked)} />
    </>
  );
  const photoQrSwitch = (
    <>
      <input type="hidden" name="photo_qr_enabled" value={String(photoQr)} />
      <input type="checkbox" role="switch" aria-label="사진 QR 받기 사용" checked={photoQr}
        onChange={(event) => setPhotoQr(event.currentTarget.checked)} />
    </>
  );
  const currentColumns = Number(gridNumbers.grid_columns) || KIOSK_GRID_LIMIT;
  const currentRows = Number(gridNumbers.grid_rows) || KIOSK_GRID_LIMIT;
  const gridNumberLimits = {
    grid_columns: KIOSK_GRID_LIMIT,
    grid_rows: KIOSK_GRID_LIMIT,
    grid_center_column: currentColumns,
    grid_center_row: currentRows,
    grid_center_width: Math.max(1, currentColumns - (Number(gridNumbers.grid_center_column) || 1) + 1),
    grid_center_height: Math.max(1, currentRows - (Number(gridNumbers.grid_center_row) || 1) + 1),
  };

  function renderGridNumber(item: GridNumberField) {
    return (
      <label className={fieldClass} key={item.name}>
        <span className={project ? css.fieldTitle : undefined}>{item.label}</span>
        <input name={item.name} type="number" inputMode="numeric" className={inputClass}
          min={1} max={gridNumberLimits[item.name]} step={1} required value={gridNumbers[item.name]}
          onChange={(event) => {
            const value = event.currentTarget.value;
            setGridNumbers((current) => ({ ...current, [item.name]: value }));
          }} />
      </label>
    );
  }

  const gridConfiguration = (
    <div className={css.gridConfiguration}>
      <fieldset className={css.layoutGroup}>
        <legend className={css.fieldTitle}>그리드 배치</legend>
        <div className={css.gridSizeFields}>
          {gridSizeFields.map(renderGridNumber)}
          <label className={fieldClass}>
            <span className={project ? css.fieldTitle : undefined}>화면 테마</span>
            <select name="grid_theme" className={inputClass} value={gridTheme}
              onChange={(event) => setGridTheme(event.currentTarget.value === "light" ? "light" : "dark")}>
              <option value="dark">어두운 테마</option>
              <option value="light">밝은 테마</option>
            </select>
          </label>
        </div>
      </fieldset>
      <fieldset className={css.layoutGroup}>
        <legend className={css.fieldTitle}>가운데 블록</legend>
        <div className={css.gridCenterFields}>{gridCenterFields.map(renderGridNumber)}</div>
        <p className={project ? css.hint : styles.muted}>왼쪽 위가 1열, 1행이에요. 사진이 들어갈 칸을 하나 이상 남겨 주세요.</p>
      </fieldset>
    </div>
  );
  const sloganField = (
    <label className={fieldClass}>
      <span className={project ? css.fieldTitle : undefined}>가운데 슬로건</span>
      {project && <span className={css.hint}>로고 아래에 표시돼요</span>}
      <input name="grid_slogan" className={inputClass} value={slogan}
        onChange={(event) => setSlogan(event.currentTarget.value)} placeholder="Smart Pivot 2027" maxLength={120} />
    </label>
  );

  if (!project) {
    return (
      <div className={styles.formGrid}>
        {renderTextField(textFields[0])}
        <label className={styles.field}>
          공개 주소 (/k/)
          <input name="slug" className={styles.input} placeholder="ihcf-2026" pattern={slugPattern}
            title="영문 소문자, 숫자, 하이픈" autoCapitalize="none" spellCheck={false} required maxLength={80} />
        </label>
        {textFields.slice(1).map(renderTextField)}
        <label className={styles.field}>브랜드 색상{colorPicker}</label>
        <label className={styles.field}>
          로고 이미지
          <input name="logo" type="file" className={styles.input} accept={imageAccept} />
        </label>
        <div className={adminStyles.featureSwitches} role="group" aria-label="키오스크 기능">
          <label className={adminStyles.statusToggle}>{gridSwitch}그리드 대기화면 사용</label>
          <label className={adminStyles.statusToggle} hidden={!showFeatureSwitches}>{searchSwitch}이름 검색 사용</label>
          <label className={adminStyles.statusToggle} hidden={!showFeatureSwitches}>{mailSwitch}메일요청 사용</label>
          {gridEnabled && <>
            <label className={adminStyles.statusToggle}>{photoEnlargeSwitch}사진 확대 사용</label>
            <label className={adminStyles.statusToggle}>{photoQrSwitch}사진 QR 받기 사용</label>
          </>}
          {gridEnabled && <p className={styles.muted + " " + adminStyles.featureNote}>그리드 모드의 갤러리는 보기 전용입니다.</p>}
        </div>
        <fieldset className={adminStyles.gridFields} hidden={!gridEnabled} disabled={!gridEnabled}>
          {gridConfiguration}
          <div className={styles.formGrid}>
            {sloganField}
            <label className={styles.field}>
              배경 이미지
              <input name="grid_background" type="file" className={styles.input} accept={imageAccept} />
              <span className={styles.muted}>세로 1024 × 1366 권장 · 로고와 배경 합계 4MB 이하</span>
            </label>
            <label className={styles.field}>
              가로 배경 이미지
              <input name="grid_landscape_background" type="file" className={styles.input} accept={imageAccept} />
              <span className={styles.muted}>피날레용 1920 × 1080 권장. 비워 두면 세로 배경을 사용합니다.</span>
            </label>
          </div>
        </fieldset>
      </div>
    );
  }

  return (
    <div className={css.settings}>
      <div className={css.columns}>
        {textFields.map(renderTextField)}
        <div className={css.field}>
          <label className={css.fieldTitle} htmlFor="kiosk-brand-hex">브랜드 색상</label>
          <div className={css.colorRow}>
            {colorPicker}
            <input type="hidden" name="brand_color" value={brandColor ?? brandHex} />
            <input id="kiosk-brand-hex" aria-label="브랜드 색상 HEX" className={css.input} value={brandHex}
              required pattern="#?[0-9A-Fa-f]{6}" maxLength={7} spellCheck={false}
              title="6자리 HEX 색상" onChange={(event) => setBrandHex(event.currentTarget.value)} />
          </div>
        </div>
        <ImageEditor kind="logo" project={project} draft={logo} onChange={setLogo}
          otherFileSize={draftFileSize(background) + draftFileSize(landscapeBackground)} />
      </div>
      <fieldset className={css.features}>
        <legend className={css.fieldTitle}>기능</legend>
        <div className={css.featureList}>
          <FeatureSwitch label="그리드 대기화면" hint="대기화면을 사진 그리드로 표시">{gridSwitch}</FeatureSwitch>
          <FeatureSwitch label="이름 검색" hint="갤러리에서 성함으로 사진 찾기">{searchSwitch}</FeatureSwitch>
          <FeatureSwitch label="메일요청" hint={gridEnabled ? "그리드 모드에서는 메일요청이 꺼져 있어요" : "갤러리에서 사진을 메일로 요청"}>{mailSwitch}</FeatureSwitch>
          {gridEnabled && <>
            <FeatureSwitch label="사진 확대 사용" hint="대기화면에서 사진을 누르면 크게 표시">{photoEnlargeSwitch}</FeatureSwitch>
            <FeatureSwitch label="사진 QR 받기 사용" hint="사진 확대 화면에 다운로드 QR 표시">{photoQrSwitch}</FeatureSwitch>
          </>}
        </div>
      </fieldset>
      <fieldset className={css.gridDisplay} hidden={!gridEnabled} disabled={!gridEnabled}>
        {gridConfiguration}
        <div className={css.columns}>
          {sloganField}
          <div className={css.backgroundFields}>
            <ImageEditor kind="background" project={project} draft={background} onChange={setBackground}
              otherFileSize={draftFileSize(logo) + draftFileSize(landscapeBackground)} />
            <ImageEditor kind="landscape-background" project={project} draft={landscapeBackground} onChange={setLandscapeBackground}
              otherFileSize={draftFileSize(logo) + draftFileSize(background)} />
          </div>
        </div>
      </fieldset>
    </div>
  );
}
