import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { readAllPersonSelectRows } from "@/lib/person-select/paging";
import { PublicSelectionRequestError } from "@/lib/select-gallery/publicSelectionValidation";
import { isKioskAdmin } from "./adminSession";
import { kioskLogoPath, kioskPhotoPaths, removeKioskAssets, storeKioskLogo, storeKioskPhoto } from "./images";
import { searchKioskPhotos, type KioskSearchPhoto } from "./search";
import { KioskError, kioskImageFile, kioskProjectData, kioskSlug, kioskUploadData, kioskUuid } from "./validation";
import type { KioskAdminPhoto, KioskPhoto, KioskProject, KioskRequest } from "./types";

const PROJECT_FIELDS = "id,slug,title,event_name,event_datetime,venue,brand_color,logo_asset_id,search_enabled,mail_request_enabled";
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
    .select(PROJECT_FIELDS).order("created_at", { ascending: false }).order("id").range(from, to));
}

export async function listKioskPhotos(projectId: string, name: string) {
  const db = getSupabaseAdmin();
  if (name) {
    const photos = await readAllPersonSelectRows<KioskSearchPhoto>((from, to) => db.from("kiosk_photos")
      .select(`${PHOTO_FIELDS},created_at,ocr_text,matched_name`).eq("project_id", projectId)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, to));
    return searchKioskPhotos(photos, name);
  }
  return readAllPersonSelectRows<KioskPhoto>((from, to) => db.from("kiosk_photos")
    .select(PHOTO_FIELDS).eq("project_id", projectId).order("created_at", { ascending: false })
    .order("id", { ascending: false }).range(from, to));
}

export async function listKioskAdminPhotos(projectId: string) {
  return readAllPersonSelectRows<KioskAdminPhoto>((from, to) => getSupabaseAdmin().from("kiosk_photos")
    .select("id,file_name,asset_id,ocr_text,matched_name,match_status").eq("project_id", projectId)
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

async function stageLogo(projectId: string, form: FormData) {
  const logo = form.get("logo");
  if (logo === null || (logo instanceof File && !logo.size)) return null;
  const assetId = randomUUID();
  const path = kioskLogoPath(projectId, assetId);
  await storeKioskLogo(getSupabaseAdmin(), path, kioskImageFile(logo));
  return { assetId, path };
}

export async function createKioskProject(form: FormData) {
  const slug = kioskSlug.safeParse(form.get("slug"));
  if (!slug.success) throw new KioskError("공개 주소는 소문자, 숫자, 하이픈으로 입력해 주세요.");
  const details = kioskProjectData(form);
  const { token, hash } = generateToken();
  const id = randomUUID();
  const logo = await stageLogo(id, form);
  const db = getSupabaseAdmin();
  const { data, error } = await db.from("kiosk_projects").insert({
    ...details, id, slug: slug.data, upload_token_hash: hash, logo_asset_id: logo?.assetId ?? null,
  }).select(PROJECT_FIELDS).single<KioskProject>();
  if (error?.code === "23505") {
    if (logo) await removeKioskAssets(db, [logo.path]);
    throw new KioskError("같은 공개 주소를 쓰는 키오스크가 있습니다.", 409);
  }
  if (error) throw error;
  return { project: data, uploadToken: token };
}

export async function updateKioskProject(project: KioskProject, form: FormData) {
  const details = kioskProjectData(form);
  const logo = await stageLogo(project.id, form);
  const db = getSupabaseAdmin();
  const update = db.from("kiosk_projects")
    .update({ ...details, ...(logo ? { logo_asset_id: logo.assetId } : {}) }).eq("id", project.id);
  if (logo) {
    if (project.logo_asset_id) update.eq("logo_asset_id", project.logo_asset_id);
    else update.is("logo_asset_id", null);
  }
  const { data, error } = await update.select(PROJECT_FIELDS).maybeSingle<KioskProject>();
  if (error) throw error;
  if (!data) {
    if (logo) await removeKioskAssets(db, [logo.path]);
    throw new KioskError("설정이 변경되었습니다. 새로고침 후 다시 시도해 주세요.", 409);
  }
  if (logo && project.logo_asset_id) {
    await removeKioskAssets(db, [kioskLogoPath(project.id, project.logo_asset_id)]);
  }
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
  await storeKioskPhoto(db, projectId, assetId, file);
  const { data, error } = await db.rpc("kiosk_ingest_photo", {
    p_project_id: projectId, p_token_hash: tokenHash, p_file_name: input.file_name, p_asset_id: assetId,
    p_ocr_text: input.ocr_text, p_matched_name: input.matched_name, p_match_status: input.match_status,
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
