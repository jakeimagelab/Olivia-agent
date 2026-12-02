import type { NextRequest } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { personSelectGallerySettings } from "@/lib/person-select/gallery";
import { galleryAttendeeCsv, parseGalleryRoster, planGalleryAttendees, type GalleryAttendee } from "@/lib/person-select/galleryRoster";
import { readAllPersonSelectRows } from "@/lib/person-select/paging";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function loadRoster(eventId: string) {
  const db = getSupabaseAdmin();
  const { data: event, error } = await db.from("person_select_events").select("*").eq("id", eventId).maybeSingle();
  if (error) throw error;
  if (event?.delivery_mode !== "gallery") return null;
  const people = await readAllPersonSelectRows<GalleryAttendee>((from, to) => db.from("person_select_people")
    .select("id,display_name,group_label,pin_code").eq("event_id", eventId).order("display_name").order("id").range(from, to));
  return { db, event, people };
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { eventId } = await params;
  const roster = await loadRoster(eventId);
  if (!roster) return Response.json({ ok: false, error: "행사 갤러리를 찾을 수 없어요." }, { status: 404 });
  const form = await request.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File) || file.size < 1 || file.size > 2_000_000) {
    return Response.json({ ok: false, error: "2MB 이하의 엑셀 또는 CSV 파일을 선택해 주세요." }, { status: 400 });
  }
  const secret = process.env.PERSON_SELECT_SESSION_SECRET ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) return Response.json({ ok: false, error: "참석자 등록 설정을 확인해 주세요." }, { status: 503 });
  const pinMode = personSelectGallerySettings(roster.event.brand_settings, roster.event.slug).pinMode ?? "random";
  try {
    const rows = parseGalleryRoster(new Uint8Array(await file.arrayBuffer()), file.name);
    const plan = planGalleryAttendees({ rows, eventId, secret, pinMode, existing: roster.people });
    if (plan.inserts.length) {
      const { error } = await roster.db.from("person_select_people").upsert(plan.inserts, { onConflict: "id", ignoreDuplicates: true });
      if (error?.code === "23505") return Response.json({ ok: false, error: "이미 사용 중인 PIN이 있습니다. 목록을 확인하고 다시 시도해 주세요." }, { status: 409 });
      if (error) throw error;
    }
    return Response.json({ ok: true, added: plan.inserts.length, existing: plan.existingCount });
  } catch (error) {
    const message = error instanceof Error ? error.message : "참석자 명단을 등록하지 못했습니다.";
    return Response.json({ ok: false, error: message }, { status: 400 });
  }
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const roster = await loadRoster((await params).eventId);
  if (!roster) return Response.json({ ok: false, error: "행사 갤러리를 찾을 수 없어요." }, { status: 404 });
  return new Response(galleryAttendeeCsv(roster.people), {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="attendee-pins.csv"',
    },
  });
}
