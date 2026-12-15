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

export type KioskProject = KioskFeatures & {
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

const seoulTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

export function kioskRequestTime(value: string) {
  return seoulTime.format(new Date(value));
}
