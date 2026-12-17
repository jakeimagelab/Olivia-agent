import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { unstable_cache } from "next/cache";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { readAllPersonSelectRows } from "@/lib/person-select/paging";
import { PublicSelectionRequestError } from "@/lib/select-gallery/publicSelectionValidation";
import { isKioskAdmin } from "./adminSession";
import { KIOSK_BUCKET, kioskBackgroundPath, kioskLandscapeBackgroundPath, kioskLogoPath, kioskPhotoPaths, removeKioskAssets, storeKioskProjectImage, storeKioskPhoto } from "./images";
import { searchKioskPhotos, type KioskSearchPhoto } from "./search";
import { KioskError, kioskImageFile, kioskProjectData, kioskSlug, kioskUploadData, kioskUuid } from "./validation";
import {
  KIOSK_GRID_DEFAULTS, KIOSK_IMAGE_LIMIT, isLegacyKioskGrid, kioskMediaUrl,
  type KioskAdminPhoto, type KioskGridSettings, type KioskPhoto, type KioskProject, type KioskQrPhoto, type KioskRequest,
} from "./types";

const PROJECT_FIELDS = "id,slug,title,event_name,event_datetime,venue,brand_color,logo_asset_id,search_enabled,mail_request_enabled,grid_mode_enabled,grid_slogan,grid_background_asset_id,grid_landscape_background_asset_id,"
  + Object.keys(KIOSK_GRID_DEFAULTS).join(",");
const PHOTO_FIELDS = "id,file_name,asset_id";
const REQUEST_FIELDS = "id,name,organization,phone,email,created_at,sent_at,items:kiosk_request_items(photo_id,file_name,position)";

const privateHeaders = { "Cache-Control": "private, no-store" };

export function kioskJson(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: privateHeaders });
}

export async function kioskResponse(action: () => Promise<Response>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof KioskError || error instanceof PublicSelectionRequestError) {
      return kioskJson({ ok: false, error: error.message }, error.status);
    }
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    const message = error && typeof error === "object" && "message" in error && typeof error.message === "string"
      ? error.message.split(/[\r\n]/, 1)[0]
        .replace(/"[^"]*"|'[^']*'|https?:\/\/\S+/gi, "[가림]")
        .replace(/[\w.+-]+@[\w.-]+\.[A-Z]{2,}/gi, "[가림]")
        .replace(/\+?\d[\d .()-]{7,}\d/g, "[가림]")
        .replace(/\S+\.(?:jpe?g|png|webp)\b/gi, "[가림]")
        .replace(/\p{Script=Hangul}+/gu, "[가림]").slice(0, 240)
      : "";
    console.error("[photo-kiosk] Request failed", typeof code === "string" ? code : "unexpected", message);
    return kioskJson({ ok: false, error: "키오스크 요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요." }, 503);
  }
}

export function kioskAdminResponse(request: NextRequest, action: () => Promise<Response>) {
  if (!isKioskAdmin(request)) {
    return kioskJson({ ok: false, error: "키오스크를 관리하려면 관리자 비밀번호로 로그인해 주세요." }, 401);
  }
  return kioskResponse(action);
}

export async function findKioskProject(field: "id" | "slug", value: string) {
  if (!(field === "id" ? kioskUuid : kioskSlug).safeParse(value).success) return null;
  const { data, error } = await getSupabaseAdmin().from("kiosk_projects")
    .select(PROJECT_FIELDS).eq(field, value).maybeSingle<KioskProject>();
  if (error) throw error;
  return data;
}

export async function requireKioskProject(field: "id" | "slug", value: string) {
  const project = await findKioskProject(field, value);
  if (!project) throw new KioskError("키오스크 프로젝트를 찾지 못했습니다.", 404);
  return project;
}

export async function listKioskProjects() {
  return readAllPersonSelectRows<KioskProject>((from, to) => getSupabaseAdmin().from("kiosk_projects")
    .select(PROJECT_FIELDS).order("created_at", { ascending: false }).order("id").range(from, to)
    .overrideTypes<KioskProject[], { merge: false }>());
}

export async function listKioskPhotos(
  projectId: string, name: string, gridSlug?: string, settings: KioskGridSettings = KIOSK_GRID_DEFAULTS,
) {
  const db = getSupabaseAdmin();
  if (name) {
    const photos = await readAllPersonSelectRows<KioskSearchPhoto>((from, to) => db.from("kiosk_photos")
      .select(`${PHOTO_FIELDS},created_at,ocr_text,matched_name`).eq("project_id", projectId)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, to));
    return searchKioskPhotos(photos, name);
  }
  const fields = gridSlug ? `${PHOTO_FIELDS},grid_slot,grid_span_override,width,height` : PHOTO_FIELDS;
  type PhotoRow = KioskPhoto & Pick<KioskAdminPhoto, "grid_span_override" | "width" | "height">;
  const photos = await readAllPersonSelectRows<PhotoRow>((from, to) => db.from("kiosk_photos")
    .select(fields)
    .eq("project_id", projectId).order("created_at", { ascending: false })
    .order("id", { ascending: false }).range(from, to).overrideTypes<PhotoRow[], { merge: false }>());
  if (!gridSlug) return photos;
  const legacy = isLegacyKioskGrid(settings);
  return photos.map(({ id, file_name, asset_id, grid_slot, grid_span_override, width, height }) => {
    const is_horizontal = (width ?? 0) > (height ?? 0) && Boolean(height);
    const grid_span = grid_span_override ?? (!legacy && is_horizontal ? 2 : 1);
    return { id, file_name, asset_id, grid_slot, grid_span, is_horizontal, image_url: kioskMediaUrl(gridSlug, id, asset_id, true) };
  });
}

const qrUrlDay = 24 * 60 * 60;
type QrPhotoRow = KioskPhoto & {
  kiosk_projects: Pick<KioskProject, "id" | "event_name" | "brand_color" | "logo_asset_id">;
};

// Each asset ID represents an immutable upload. Reusing its URLs within a
// daily window keeps CDN keys stable while leaving at least 24 hours on the token.
const signKioskQrAssets = unstable_cache(async ({ projectId, assetId, logoId }: {
  projectId: string;
  assetId: string;
  logoId: string | null;
  signingDay: number;
}) => {
  const paths = kioskPhotoPaths(projectId, assetId);
  const logoPath = logoId ? kioskLogoPath(projectId, logoId) : null;
  const keys = logoPath ? [paths.thumb, paths.preview, logoPath] : [paths.thumb, paths.preview];
  const { data, error } = await getSupabaseAdmin().storage.from(KIOSK_BUCKET).createSignedUrls(keys, 2 * qrUrlDay);
  if (error) throw error;
  const original = data.find((item) => item.path === paths.preview)?.signedUrl;
  if (!original) return null;
  const preview = data.find((item) => item.path === paths.thumb)?.signedUrl ?? original;
  const logo = data.find((item) => item.path === logoPath)?.signedUrl ?? null;
  return { original, preview, logo };
}, ["kiosk-qr-assets-v1"], { revalidate: 2 * qrUrlDay });

export async function findKioskQrPhoto(projectSlug: string, photoId: string): Promise<KioskQrPhoto | null> {
  if (!kioskSlug.safeParse(projectSlug).success || !kioskUuid.safeParse(photoId).success) return null;
  const { data: photo, error } = await getSupabaseAdmin().from("kiosk_photos")
    .select(`${PHOTO_FIELDS},kiosk_projects!inner(id,event_name,brand_color,logo_asset_id)`)
    .eq("id", photoId).eq("kiosk_projects.slug", projectSlug).eq("kiosk_projects.photo_qr_enabled", true)
    .maybeSingle<QrPhotoRow>();
  if (error) throw error;
  if (!photo) return null;
  const project = photo.kiosk_projects;
  const urls = await signKioskQrAssets({
    projectId: project.id,
    assetId: photo.asset_id,
    logoId: project.logo_asset_id,
    signingDay: Math.floor(Date.now() / (qrUrlDay * 1_000)),
  });
  if (!urls) return null;
  const fileName = /\.jpe?g$/iu.test(photo.file_name)
    ? photo.file_name : photo.file_name.replace(/\.[^.]+$/u, "") + ".jpg";
  const download = new URL(urls.original);
  download.searchParams.set("download", fileName);
  return {
    event_name: project.event_name,
    brand_color: project.brand_color,
    logo_url: urls.logo,
    photo: { id: photo.id, file_name: fileName, preview_url: urls.preview, image_url: urls.original, download_url: download.href },
  };
}

export async function listKioskAdminPhotos(projectId: string) {
  return readAllPersonSelectRows<KioskAdminPhoto>((from, to) => getSupabaseAdmin().from("kiosk_photos")
    .select("id,file_name,asset_id,ocr_text,matched_name,match_status,width,height,grid_span_override,grid_slot,grid_span").eq("project_id", projectId)
    .order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, to));
}

export async function deleteKioskPhoto(projectId: string, photoId: string) {
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("kiosk_photos").delete()
    .eq("project_id", projectId).eq("id", photoId).select("asset_id").maybeSingle<{ asset_id: string }>();
  // Clear storage only after the database confirms the deletion. The request-items foreign key also protects concurrent requests.
  if (error?.code === "23503") throw new KioskError("메일요청에 연결된 사진입니다.", 409);
  if (error) throw error;
  if (!data) throw new KioskError("사진을 찾지 못했습니다.", 404);
  const paths = Object.values(kioskPhotoPaths(projectId, data.asset_id));
  const removed = await removeKioskAssets(db, paths) || await removeKioskAssets(db, paths);
  return { photoId, storagePending: !removed };
}

export async function listKioskRequests(projectId: string) {
  const rows = await readAllPersonSelectRows<KioskRequest>((from, to) => getSupabaseAdmin().from("kiosk_requests")
    .select(REQUEST_FIELDS).eq("project_id", projectId).order("created_at", { ascending: false })
    .order("id", { ascending: false }).range(from, to));
  return rows.map((row) => ({ ...row, items: row.items.sort((a, b) => a.position - b.position) }));
}

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function generateToken() {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}

const projectImages = [
  { field: "logo", removeField: "remove_logo", column: "logo_asset_id", kind: "logo", path: kioskLogoPath },
  { field: "grid_background", removeField: "remove_grid_background", column: "grid_background_asset_id", kind: "background", path: kioskBackgroundPath },
  { field: "grid_landscape_background", removeField: "remove_grid_landscape_background", column: "grid_landscape_background_asset_id", kind: "landscape-background", path: kioskLandscapeBackgroundPath },
] as const;

type ProjectImageColumn = typeof projectImages[number]["column"];

function projectImageInput(form: FormData, field: string) {
  const entry = form.get(field);
  return entry === "" || (entry instanceof File && !entry.size) ? null : entry;
}

async function stageProjectImages(projectId: string, form: FormData) {
  const files = projectImages.flatMap((image) => {
    const entry = projectImageInput(form, image.field);
    return entry === null ? [] : [{ image, file: kioskImageFile(entry) }];
  });
  if (files.reduce((total, { file }) => total + file.size, 0) > KIOSK_IMAGE_LIMIT) {
    throw new KioskError("로고와 배경 이미지의 합계는 4MB 이하여야 합니다.", 413);
  }

  const db = getSupabaseAdmin();
  const staged: Array<{ column: ProjectImageColumn; assetId: string; path: string }> = [];
  try {
    for (const { image, file } of files) {
      const assetId = randomUUID();
      const path = image.path(projectId, assetId);
      await storeKioskProjectImage(db, path, file, image.kind);
      staged.push({ column: image.column, assetId, path });
    }
  } catch (error) {
    if (staged.length) await removeKioskAssets(db, staged.map(({ path }) => path));
    throw error;
  }
  return staged;
}

export async function createKioskProject(form: FormData) {
  const slug = kioskSlug.safeParse(form.get("slug"));
  if (!slug.success) throw new KioskError("공개 주소는 소문자, 숫자, 하이픈으로 입력해 주세요.");
  const details = kioskProjectData(form);
  const { token, hash } = generateToken();
  const id = randomUUID();
  const staged = await stageProjectImages(id, form);
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("kiosk_projects").insert({
    ...details, id, slug: slug.data, upload_token_hash: hash,
    ...Object.fromEntries(staged.map(({ column, assetId }) => [column, assetId])),
  }).select(PROJECT_FIELDS).single<KioskProject>();
  if (error?.code === "23505") {
    if (staged.length) await removeKioskAssets(db, staged.map(({ path }) => path));
    throw new KioskError("같은 공개 주소를 쓰는 키오스크가 있습니다.", 409);
  }
  if (error) throw error;
  return { project: data, uploadToken: token };
}

export async function updateKioskProject(project: KioskProject, form: FormData) {
  const details = kioskProjectData(form, project);
  const assets: Partial<Record<ProjectImageColumn, string | null>> = {};
  for (const image of projectImages) {
    const remove = form.get(image.removeField);
    if (remove === null || remove === "") continue;
    const expected = kioskUuid.safeParse(remove);
    if (!expected.success) throw new KioskError("삭제할 이미지 정보를 확인해 주세요.");
    if (projectImageInput(form, image.field) !== null) {
      throw new KioskError("같은 이미지를 변경하면서 삭제할 수 없습니다.");
    }
    if (expected.data.toLowerCase() !== project[image.column]) {
      throw new KioskError("설정이 변경되었습니다. 새로고침 후 다시 시도해 주세요.", 409);
    }
    assets[image.column] = null;
  }
  const staged = await stageProjectImages(project.id, form);
  for (const { column, assetId } of staged) assets[column] = assetId;
  const db = getSupabaseAdmin();
  const update = db.from("kiosk_projects")
    .update({ ...details, ...assets })
    .eq("id", project.id);
  for (const { column } of projectImages) {
    if (!(column in assets)) continue;
    const previousAssetId = project[column];
    if (previousAssetId) update.eq(column, previousAssetId);
    else update.is(column, null);
  }
  const { data, error } = await update.select(PROJECT_FIELDS).maybeSingle<KioskProject>();
  // Keep the staged assets if it is unclear whether the update committed.
  if (error) throw error;
  if (!data) {
    if (staged.length) await removeKioskAssets(db, staged.map(({ path }) => path));
    throw new KioskError("설정이 변경되었습니다. 새로고침 후 다시 시도해 주세요.", 409);
  }
  const retired = projectImages.flatMap((image) => {
    const assetId = project[image.column];
    return assetId && image.column in assets ? [image.path(project.id, assetId)] : [];
  });
  if (retired.length && !(await removeKioskAssets(db, retired))) await removeKioskAssets(db, retired);
  return data;
}

export async function rotateKioskToken(projectId: string) {
  const { token, hash } = generateToken();
  const { error } = await getSupabaseAdmin().from("kiosk_projects")
    .update({ upload_token_hash: hash }).eq("id", projectId).select("id").single();
  if (error) throw error;
  return token;
}

export async function verifyKioskUploadToken(projectId: string, header: string | null) {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? "")?.[1];
  if (!token || !kioskUuid.safeParse(projectId).success) {
    throw new KioskError("업로드 토큰을 확인해 주세요.", 401);
  }
  const hash = hashToken(token);
  const { data, error } = await getSupabaseAdmin().from("kiosk_projects")
    .select("upload_token_hash").eq("id", projectId).maybeSingle<{ upload_token_hash: string }>();
  if (error) throw error;
  if (!data || !timingSafeEqual(Buffer.from(data.upload_token_hash), Buffer.from(hash))) {
    throw new KioskError("업로드 토큰을 확인해 주세요.", 401);
  }
  return hash;
}

export async function ingestKioskPhoto(projectId: string, tokenHash: string, form: FormData) {
  const input = kioskUploadData(form);
  const file = kioskImageFile(form.get("file") ?? form.get("image"));
  const assetId = randomUUID();
  const db = getSupabaseAdmin();
  const { width, height } = await storeKioskPhoto(db, projectId, assetId, file);
  const { data, error } = await db.rpc("kiosk_ingest_photo", {
    p_project_id: projectId, p_token_hash: tokenHash, p_file_name: input.file_name, p_asset_id: assetId,
    p_ocr_text: input.ocr_text, p_matched_name: input.matched_name, p_match_status: input.match_status,
    p_width: width, p_height: height,
  }).maybeSingle<{ photo_id: string; retired_asset_id: string | null }>();
  // An ambiguous RPC failure may have committed. Retain the staged version in that case.
  if (error) throw error;
  if (!data) {
    await removeKioskAssets(db, Object.values(kioskPhotoPaths(projectId, assetId)));
    throw new KioskError("업로드 토큰이 변경되었습니다. 새 토큰을 사용해 주세요.", 401);
  }
  if (data.retired_asset_id) {
    await removeKioskAssets(db, Object.values(kioskPhotoPaths(projectId, data.retired_asset_id)));
  }
  return { id: data.photo_id, file_name: input.file_name, replaced: data.retired_asset_id !== null };
}
