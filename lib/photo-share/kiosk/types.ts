export const KIOSK_API = "/api/photo-share/kiosk";
export const KIOSK_BRAND_COLOR = "#1FA9C6";
export const KIOSK_IMAGE_LIMIT = 4_000_000;
export const KIOSK_MATCH_STATUSES = ["확정", "확인필요", "중복확인"] as const;
export type KioskMatchStatus = typeof KIOSK_MATCH_STATUSES[number];

export const KIOSK_PRESENTATION_MODES = ["standby", "finale"] as const;
export type KioskPresentationMode = typeof KIOSK_PRESENTATION_MODES[number];
export type KioskPresentationCommand = {
  mode: KioskPresentationMode;
  commandId: string | null;
};

export type KioskFeatures = {
  search_enabled: boolean;
  mail_request_enabled: boolean;
};

export type KioskGridSettings = {
  grid_columns: number;
  grid_rows: number;
  grid_center_column: number;
  grid_center_row: number;
  grid_center_width: number;
  grid_center_height: number;
  grid_theme: "dark" | "light";
  photo_enlarge_enabled: boolean;
  photo_qr_enabled: boolean;
};

export const KIOSK_GRID_LIMIT = 30;
export const KIOSK_GRID_DEFAULTS: Readonly<KioskGridSettings> = {
  grid_columns: 10,
  grid_rows: 12,
  grid_center_column: 4,
  grid_center_row: 5,
  grid_center_width: 4,
  grid_center_height: 4,
  grid_theme: "dark",
  photo_enlarge_enabled: false,
  photo_qr_enabled: false,
};

export function kioskGridSettings(
  settings: Partial<KioskGridSettings>,
  fallback: Readonly<KioskGridSettings> = KIOSK_GRID_DEFAULTS,
): KioskGridSettings {
  return {
    grid_columns: settings.grid_columns ?? fallback.grid_columns,
    grid_rows: settings.grid_rows ?? fallback.grid_rows,
    grid_center_column: settings.grid_center_column ?? fallback.grid_center_column,
    grid_center_row: settings.grid_center_row ?? fallback.grid_center_row,
    grid_center_width: settings.grid_center_width ?? fallback.grid_center_width,
    grid_center_height: settings.grid_center_height ?? fallback.grid_center_height,
    grid_theme: settings.grid_theme ?? fallback.grid_theme,
    photo_enlarge_enabled: settings.photo_enlarge_enabled ?? fallback.photo_enlarge_enabled,
    photo_qr_enabled: settings.photo_qr_enabled ?? fallback.photo_qr_enabled,
  };
}

export function isLegacyKioskGrid(settings: KioskGridSettings) {
  const fields = [
    "grid_columns", "grid_rows", "grid_center_column", "grid_center_row", "grid_center_width", "grid_center_height", "grid_theme",
  ] as const;
  return fields.every((field) => settings[field] === KIOSK_GRID_DEFAULTS[field]);
}

export type KioskProject = KioskFeatures & Partial<KioskGridSettings> & {
  id: string;
  slug: string;
  title: string;
  event_name: string;
  event_datetime: string;
  venue: string;
  brand_color: string;
  logo_asset_id: string | null;
  grid_mode_enabled?: boolean;
  grid_slogan?: string;
  grid_background_asset_id?: string | null;
  grid_landscape_background_asset_id?: string | null;
};

export type KioskPhoto = {
  id: string;
  file_name: string;
  asset_id: string;
  grid_slot?: number | null;
  grid_span?: 1 | 2;
  is_horizontal?: boolean;
  image_url?: string;
};
export type KioskAdminPhoto = KioskPhoto & {
  width?: number | null;
  height?: number | null;
  grid_span_override?: 1 | 2 | null;
  ocr_text: string;
  matched_name: string | null;
  match_status: KioskMatchStatus;
};
export type KioskRequest = {
  id: string;
  name: string;
  organization: string;
  phone: string;
  email: string;
  created_at: string;
  sent_at: string | null;
  items: { photo_id: string; file_name: string; position: number }[];
};

export function kioskMediaUrl(slug: string, photoId: string, assetId: string, thumb = false) {
  const params = new URLSearchParams({ v: assetId });
  if (thumb) params.set("size", "thumb");
  return KIOSK_API + "/public/" + encodeURIComponent(slug) + "/media/" + photoId + "?" + params;
}

export function kioskJpegFileName(fileName: string) {
  return /\.jpe?g$/iu.test(fileName) ? fileName : fileName.replace(/\.[^.]+$/u, "") + ".jpg";
}

export type KioskQrPhoto = {
  event_name: string;
  brand_color: string;
  logo_url: string | null;
  photo: {
    id: string;
    file_name: string;
    preview_url: string;
    image_url: string;
    download_url: string;
  };
};

const seoulTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

export function kioskRequestTime(value: string) {
  return seoulTime.format(new Date(value));
}
