import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import sharp from "sharp";
import { isAdminSession } from "@/lib/passkey";
import { ensurePersonSelectBucket, PERSON_SELECT_BUCKET } from "@/lib/person-select/server";
import { getSupabaseAdmin } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { eventId } = await params;
  const db = getSupabaseAdmin();
  const { data: event } = await db.from("person_select_events").select("*").eq("id", eventId).maybeSingle();
  if (event?.delivery_mode !== "gallery") return Response.json({ ok: false, error: "행사 갤러리 모드를 먼저 선택해 주세요." }, { status: 404 });
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  const asset = form?.get("asset");
  if ((asset !== "logo" && asset !== "key-visual") || !(file instanceof File)
    || !["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size === 0 || file.size > 4_000_000) {
    return Response.json({ ok: false, error: "4MB 이하의 JPG, PNG 또는 WebP 이미지를 선택해 주세요." }, { status: 400 });
  }
  const assetId = randomUUID().replaceAll("-", "");
  try {
    const bytes = await sharp(Buffer.from(await file.arrayBuffer()), { limitInputPixels: 40_000_000 }).rotate()
      .resize({ width: asset === "logo" ? 1200 : 1600, height: 2000, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#030106" }).jpeg({ quality: 90 }).toBuffer();
    await ensurePersonSelectBucket();
    const { error } = await db.storage.from(PERSON_SELECT_BUCKET).upload(`${eventId}/gallery-brand/${asset}/${assetId}.jpg`, bytes, { contentType: "image/jpeg" });
    if (error) throw error;
    return Response.json({ ok: true, url: `/api/pick/${encodeURIComponent(event.slug)}/gallery/brand/${asset}/${assetId}` });
  } catch (error) {
    console.error("[person-select] gallery branding upload failed", error);
    return Response.json({ ok: false, error: "브랜드 이미지를 올리지 못했습니다." }, { status: 400 });
  }
}
