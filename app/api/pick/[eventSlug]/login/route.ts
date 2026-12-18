import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase";
import { isLoginRateLimited, normalizeLoginName } from "@/lib/person-select/core";
import { constantTimePinEqual } from "@/lib/person-select/serverSecurity";
import { matchesPersonLoginName } from "@/lib/person-select/loginNames";
import { createPersonSelectSession, createPersonSelectStaffSession, PERSON_SELECT_COOKIE, PERSON_SELECT_SESSION_SECONDS } from "@/lib/person-select/session";
import { isIndividualPersonSelectAccessAllowed } from "@/lib/person-select/projectSettings";
import { GALLERY_STAFF_NAME, isGalleryPublished, type GalleryViewer } from "@/lib/person-select/gallery";
import { verifyGalleryStaffPin } from "@/lib/person-select/galleryStaffPin";
import { readAllPersonSelectRows } from "@/lib/person-select/paging";
import { enforcePublicSelectionRateLimit, publicSelectionErrorResponse } from "@/lib/select-gallery/publicSelection";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = ["icn1"];

function ipHash(request: NextRequest) {
  const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
  const salt = process.env.PERSON_SELECT_SESSION_SECRET || process.env.INTERNAL_API_KEY || "person-select";
  return createHash("sha256").update(`${salt}:${ip}`).digest("hex");
}

function loginResponse(token: string, role: GalleryViewer["role"]) {
  const response = NextResponse.json({ ok: true, role });
  response.cookies.set(PERSON_SELECT_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: PERSON_SELECT_SESSION_SECONDS,
  });
  return response;
}

function incorrectLogin() {
  return NextResponse.json({ ok: false, error: "이름 또는 비밀번호가 맞지 않아요." }, { status: 401 });
}

export async function POST(request: NextRequest, context: { params: Promise<{ eventSlug: string }> }) {
  const { eventSlug } = await context.params;
  const db = getSupabaseAdmin();
  const hash = ipHash(request);
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  const { count } = await db.from("person_select_login_attempts")
    .select("id", { count: "exact", head: true })
    .eq("event_slug", eventSlug).eq("ip_hash", hash).eq("succeeded", false).gte("created_at", since);
  if (isLoginRateLimited(count ?? 0)) return NextResponse.json({ ok: false, error: "잠시 후 다시 시도해 주세요." }, { status: 429 });

  const body = await request.json().catch(() => ({})) as { name?: unknown; pin?: unknown };
  const name = typeof body.name === "string" ? normalizeLoginName(body.name) : "";
  const pin = typeof body.pin === "string" ? body.pin.trim() : "";
  const { data: event } = await db.from("person_select_events").select("*").eq("slug", eventSlug).maybeSingle();
  if (!event) return NextResponse.json({ ok: false, error: "행사를 찾을 수 없어요." }, { status: 404 });
  const gallery = event.delivery_mode === "gallery";
  if (gallery) {
    if (!isGalleryPublished(event)) return NextResponse.json({ ok: false, error: "아직 행사 사진이 공개되지 않았어요." }, { status: 403 });
    try {
      await enforcePublicSelectionRateLimit({ db, request, token: `event-gallery:${event.id}`, action: "person-gallery-login", limit: 20, windowSeconds: 600 });
    } catch (error) {
      return publicSelectionErrorResponse(error);
    }
    if (!/^\d{4}$/u.test(pin) || !name || name.length > 120) {
      return NextResponse.json({ ok: false, error: "이름과 비밀번호 4자리를 입력해 주세요." }, { status: 400 });
    }
  } else {
    if (!isIndividualPersonSelectAccessAllowed(event.access_mode)) return NextResponse.json({ ok: false, error: "이 프로젝트는 공용 링크에서 접속해 주세요." }, { status: 403 });
    if (event.status === "draft") return NextResponse.json({ ok: false, error: "아직 열리지 않았어요." }, { status: 403 });
  }

  if (gallery && event.staff_label_value !== undefined && name === GALLERY_STAFF_NAME) {
    const pinHash = event.staff_pin_hash as string | null;
    const verified = Boolean(pinHash && await verifyGalleryStaffPin(pin, pinHash));
    await db.from("person_select_login_attempts").insert({ event_slug: eventSlug, ip_hash: hash, succeeded: verified });
    return verified && pinHash ? loginResponse(createPersonSelectStaffSession(event.id, pinHash), "staff") : incorrectLogin();
  }

  const people = () => db.from("person_select_people").select("id,event_id,display_name,login_name,pin_code").eq("event_id", event.id);
  const matches = gallery
    ? await readAllPersonSelectRows((from, to) => people().eq("pin_code", pin).order("id").range(from, to))
    : await readAllPersonSelectRows((from, to) => people().order("id").range(from, to));
  const person = (matches ?? []).find((row) => (
    matchesPersonLoginName(row, name)
    && constantTimePinEqual(String(row.pin_code ?? ""), pin)
  ));
  await db.from("person_select_login_attempts").insert({ event_slug: eventSlug, ip_hash: hash, succeeded: Boolean(person) });
  if (!person) return incorrectLogin();

  const now = new Date().toISOString();
  await db.from("person_select_people").update({ first_seen_at: now, last_seen_at: now, updated_at: now }).eq("id", person.id);
  return loginResponse(createPersonSelectSession(person.id, event.id), "attendee");
}
