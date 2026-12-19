import { z } from "zod";
import {
  KIOSK_BRAND_COLOR, KIOSK_GRID_DEFAULTS, KIOSK_GRID_LIMIT, KIOSK_IMAGE_LIMIT, KIOSK_MATCH_STATUSES,
  kioskGridSettings, type KioskGridSettings,
} from "./types";

export class KioskError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const kioskUuid = z.uuid();
export const kioskSlug = z.string().trim().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const kioskName = z.string().trim().min(1).max(80);
const optionalText = (length: number) => z.string().trim().max(length);
const optionalToggle = z.enum(["true", "false"]).transform((value) => value === "true").optional();
const projectSchema = z.object({
  title: z.string().trim().min(1).max(120),
  event_name: z.string().trim().min(1).max(150),
  event_datetime: optionalText(100),
  venue: optionalText(150),
  brand_color: z.string().regex(/^#[a-f0-9]{6}$/i),
  grid_mode_enabled: optionalToggle,
  grid_slogan: optionalText(120).optional(),
  search_enabled: optionalToggle,
  mail_request_enabled: optionalToggle,
});

const gridDimension = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(KIOSK_GRID_LIMIT)).optional();
const gridSchema = z.object({
  grid_columns: gridDimension,
  grid_rows: gridDimension,
  grid_center_column: gridDimension,
  grid_center_row: gridDimension,
  grid_center_width: gridDimension,
  grid_center_height: gridDimension,
  grid_theme: z.enum(["dark", "light"]).optional(),
  photo_enlarge_enabled: optionalToggle,
  photo_qr_enabled: optionalToggle,
});

export function kioskProjectData(form: FormData, existing: Partial<KioskGridSettings> = {}) {
  const details = projectSchema.safeParse({
    title: form.get("title"),
    event_name: form.get("event_name"),
    event_datetime: form.get("event_datetime") ?? "",
    venue: form.get("venue") ?? "",
    brand_color: form.get("brand_color") ?? KIOSK_BRAND_COLOR,
    grid_mode_enabled: form.getAll("grid_mode_enabled").at(-1),
    grid_slogan: form.get("grid_slogan") ?? undefined,
    search_enabled: form.getAll("search_enabled").at(-1),
    mail_request_enabled: form.getAll("mail_request_enabled").at(-1),
  });
  if (!details.success) throw new KioskError("프로젝트명, 행사명과 브랜드 색상을 확인해 주세요.");
  const grid = gridSchema.safeParse(Object.fromEntries(Object.keys(KIOSK_GRID_DEFAULTS)
    .map((field) => [field, form.getAll(field).at(-1)])));
  if (!grid.success) throw new KioskError("그리드와 사진 설정을 확인해 주세요.");
  const {
    grid_columns: columns, grid_rows: rows, grid_center_column: column, grid_center_row: row,
    grid_center_width: width, grid_center_height: height,
  } = kioskGridSettings(grid.data, kioskGridSettings(existing));
  if (column + width - 1 > columns || row + height - 1 > rows || width * height === columns * rows) {
    throw new KioskError("가운데 블록이 그리드 안에 들어가고 사진 칸이 한 개 이상 남아야 합니다.");
  }
  return { ...details.data, ...grid.data };
}

export const kioskFileName = z.string().min(1).max(255).refine(
  (value) => value.trim() === value && !/[/\\\p{Cc}]/u.test(value) && value !== "." && value !== "..",
);

const uploadSchema = z.object({
  file_name: kioskFileName,
  ocr_text: z.string().max(8_000),
  matched_name: kioskName.nullable(),
  match_status: z.enum(KIOSK_MATCH_STATUSES),
});

export function kioskUploadData(form: FormData) {
  const name = form.get("matched_name");
  const upload = uploadSchema.safeParse({
    file_name: form.get("file_name"),
    ocr_text: form.get("ocr_text") ?? "",
    matched_name: name === null || name === "" || name === "null" ? null : name,
    match_status: form.get("match_status"),
  });
  if (!upload.success) {
    throw new KioskError("원본 파일명, OCR 텍스트, 매칭 이름과 상태를 확인해 주세요.");
  }
  return upload.data;
}

const kioskEmail = z.string().trim().max(254).pipe(z.email());
export const kioskPhone = z.string().trim().min(1).max(40);

export const kioskRequestSchema = z.object({
  requestId: kioskUuid,
  name: kioskName,
  organization: optionalText(150).default(""),
  phone: kioskPhone,
  email: kioskEmail,
  photoIds: z.array(kioskUuid).min(1).refine((ids) => new Set(ids).size === ids.length),
});

export async function kioskFormData(request: Request) {
  if (!request.headers.get("content-type")?.startsWith("multipart/form-data")) {
    throw new KioskError("multipart/form-data 형식으로 보내 주세요.", 415);
  }
  if (Number(request.headers.get("content-length")) > KIOSK_IMAGE_LIMIT + 200_000) {
    throw new KioskError("이미지 파일 크기는 4MB 이하여야 합니다.", 413);
  }
  try {
    return await request.formData();
  } catch {
    throw new KioskError("업로드 양식을 읽지 못했습니다.");
  }
}

export function kioskImageFile(entry: FormDataEntryValue | null) {
  if (!(entry instanceof File) || !entry.size) throw new KioskError("이미지 파일을 선택해 주세요.");
  if (entry.size > KIOSK_IMAGE_LIMIT) throw new KioskError("이미지 파일 크기는 4MB 이하여야 합니다.", 413);
  return entry;
}
