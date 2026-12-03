import type { NextRequest } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { isRemoteJobUuid } from "@/lib/remote-jobs/requestValidation";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export async function PATCH(request: NextRequest, context: { params: Promise<{ eventId: string; deliveryId: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { eventId, deliveryId } = await context.params;
  const raw = await request.json().catch(() => null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return Response.json({ ok: false, error: "배정할 참석자를 확인해 주세요." }, { status: 400 });
  const body = raw as Record<string, unknown>;
  const personId = typeof body.personId === "string" && body.personId ? body.personId : null;
  const groupLabel = typeof body.groupLabel === "string" ? body.groupLabel.trim().slice(0, 200) : null;
  const db = getSupabaseAdmin();
  const { data: event } = await db.from("person_select_events").select("*").eq("id", eventId).maybeSingle();
  if (!event) return Response.json({ ok: false, error: "프로젝트를 찾을 수 없습니다." }, { status: 404 });
  if (event.delivery_mode === "gallery") {
    const { ownerIds, expectedUpdatedAt } = body;
    if (!Array.isArray(ownerIds) || !ownerIds.every(isRemoteJobUuid) || !isRemoteJobUuid(deliveryId)
      || (expectedUpdatedAt != null && (typeof expectedUpdatedAt !== "string" || !Number.isFinite(Date.parse(expectedUpdatedAt))))) {
      return Response.json({ ok: false, error: "배정할 사진과 참석자를 확인해 주세요." }, { status: 400 });
    }
    const ids = [...new Set(ownerIds.map((id) => id.toLowerCase()))];
    const { data: updatedAt, error } = await db.rpc("assign_person_select_gallery_photo_owners", {
      p_event_id: eventId, p_delivery_id: deliveryId, p_owner_ids: ids, p_expected_updated_at: expectedUpdatedAt ?? null,
    });
    if (error?.code === "PGRST202") {
      return Response.json({ ok: false, error: "개인 사진 배정용 마이그레이션을 먼저 적용해 주세요." }, { status: 409 });
    }
    if (error?.code === "P0002") return Response.json({ ok: false, error: "배정할 개인 사진을 찾을 수 없습니다." }, { status: 404 });
    if (error?.code === "22023") return Response.json({ ok: false, error: "이 행사의 참석자를 선택해 주세요. 클로즈업 사진은 한 명 이상 배정해야 합니다." }, { status: 400 });
    if (error && ["40001", "23505"].includes(error.code)) {
      return Response.json({ ok: false, error: "현재 배정과 충돌합니다. 사진 목록을 새로고침한 뒤 다시 시도해 주세요." }, { status: 409 });
    }
    if (error || typeof updatedAt !== "string") return Response.json({ ok: false, error: "사진 배정을 저장하지 못했습니다." }, { status: 500 });
    return Response.json({ ok: true, ownerIds: ids, updatedAt });
  }
  if (event.access_mode === "individual") {
    if (!personId) return Response.json({ ok: false, error: "연결할 고객을 선택해 주세요." }, { status: 400 });
    const { data: person } = await db.from("person_select_people").select("id").eq("id", personId).eq("event_id", eventId).maybeSingle();
    if (!person) return Response.json({ ok: false, error: "이 프로젝트의 고객이 아닙니다." }, { status: 400 });
  }
  const update = event.access_mode === "project_shared"
    ? { person_id: null, group_label: groupLabel, link_method: "manual", updated_at: new Date().toISOString() }
    : { person_id: personId, group_label: null, link_method: "manual", updated_at: new Date().toISOString() };
  const query = db.from("person_select_deliveries").update(update).eq("id", deliveryId).eq("event_id", eventId);
  if (event.delivery_mode !== undefined) query.is("delivery_kind", null);
  if (event.staff_label_value !== undefined) query.is("source_path", null);
  const { data, error } = await query.select("*").maybeSingle();
  if (error) return Response.json({ ok: false, error: error.message }, { status: 400 });
  if (!data) return Response.json({ ok: false, error: "배정할 사진을 찾을 수 없습니다. 폴더에서 올린 사진의 배정은 파일명으로 정합니다." }, { status: 404 });
  return Response.json({ ok: true, delivery: data });
}
