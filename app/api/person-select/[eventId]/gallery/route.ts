import type { NextRequest } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { GALLERY_STAFF_LABEL_MAX_LENGTH, personSelectGallerySettings } from "@/lib/person-select/gallery";
import { personSelectAdminEvent } from "@/lib/person-select/adminData";
import { createGalleryStaffPinCredential, verifyGalleryStaffPin } from "@/lib/person-select/galleryStaffPin";
import type { PersonSelectEvent } from "@/lib/person-select/types";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";
const settingsFields = "delivery_mode,delivery_published_at,brand_settings,delivery_retention_days";
type SettingsRow = Pick<PersonSelectEvent, "delivery_mode" | "delivery_published_at" | "brand_settings" | "delivery_retention_days" | "staff_label_value" | "staff_pin_hash">;

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ eventId: string }> }) {
  if (!isAdminSession(request)) return Response.json({ ok: false, error: "관리자 로그인이 필요합니다." }, { status: 401 });
  const { eventId } = await params;
  const db = getSupabaseAdmin();
  const { data: event, error: loadError } = await db.from("person_select_events").select("*").eq("id", eventId).maybeSingle();
  if (loadError) return Response.json({ ok: false, error: "행사를 불러오지 못했습니다." }, { status: 500 });
  if (!event) return Response.json({ ok: false, error: "행사를 찾을 수 없습니다." }, { status: 404 });
  if (event.delivery_mode === undefined) {
    return Response.json({ ok: false, error: "행사 갤러리 DB 마이그레이션을 먼저 적용해 주세요." }, { status: 409 });
  }
  const raw = await request.json().catch(() => null);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return Response.json({ ok: false, error: "갤러리 설정을 확인해 주세요." }, { status: 400 });
  const body = raw as Record<string, unknown>;
  if (body.delivery_mode !== undefined && body.delivery_mode !== "review" && body.delivery_mode !== "gallery") {
    return Response.json({ ok: false, error: "전달 방식을 선택해 주세요." }, { status: 400 });
  }
  const mode = body.delivery_mode ?? event.delivery_mode;
  const retentionDays = body.delivery_retention_days;
  if (retentionDays !== undefined && (!Number.isInteger(retentionDays) || Number(retentionDays) < 1 || Number(retentionDays) > 3650)) {
    return Response.json({ ok: false, error: "보관 기간은 1~3650일로 입력해 주세요." }, { status: 400 });
  }
  const suppliedBrand = body.brand_settings as Record<string, unknown> | null | undefined;
  const downloadPersonal = body.staff_can_download_personal ?? suppliedBrand?.staffCanDownloadPersonal;
  if ((body.staff_can_download_personal !== undefined && typeof body.staff_can_download_personal !== "boolean")
    || (suppliedBrand?.staffCanDownloadPersonal !== undefined && typeof suppliedBrand.staffCanDownloadPersonal !== "boolean")) {
    return Response.json({ ok: false, error: "직원의 원본 다운로드 설정을 확인해 주세요." }, { status: 400 });
  }
  const staffSettings = body.staff_label_value !== undefined || body.generate_staff_pin === true || downloadPersonal !== undefined;
  if (mode !== "gallery" && (body.publish === true || body.brand_settings !== undefined || staffSettings)) {
    return Response.json({ ok: false, error: "행사 갤러리 모드를 먼저 선택해 주세요." }, { status: 409 });
  }
  const supportsStaff = event.staff_label_value !== undefined;
  if (staffSettings && !supportsStaff) return Response.json({ ok: false, error: "행사 갤러리 V2 마이그레이션을 먼저 적용해 주세요." }, { status: 409 });
  const staffLabel = typeof body.staff_label_value === "string" ? body.staff_label_value.trim().normalize("NFC") : "";
  if (body.staff_label_value !== undefined && (!staffLabel || staffLabel.length > GALLERY_STAFF_LABEL_MAX_LENGTH || /[\u0000-\u001f\u007f]/u.test(staffLabel))) {
    return Response.json({ ok: false, error: "라벨 값을 1~100자로 입력해 주세요." }, { status: 400 });
  }
  let pin = body.generate_staff_pin === true ? await createGalleryStaffPinCredential() : null;
  while (pin && event.staff_pin_hash && await verifyGalleryStaffPin(pin.pin, event.staff_pin_hash)) {
    pin = await createGalleryStaffPinCredential();
  }
  const now = new Date().toISOString();
  const publish = body.publish === true && !event.delivery_published_at;
  const updatesBrand = body.brand_settings !== undefined || downloadPersonal !== undefined;
  const existingBrand = personSelectGallerySettings(event.brand_settings, event.slug);
  const patch = {
    ...(body.delivery_mode !== undefined ? { delivery_mode: mode } : {}),
    ...(retentionDays !== undefined ? { delivery_retention_days: retentionDays } : {}),
    ...(updatesBrand ? { brand_settings: {
      ...(body.brand_settings === undefined ? event.brand_settings : personSelectGallerySettings(body.brand_settings, event.slug)),
      staffCanDownloadPersonal: downloadPersonal ?? existingBrand.staffCanDownloadPersonal ?? false,
    } } : {}),
    ...(body.staff_label_value !== undefined ? { staff_label_value: staffLabel } : {}),
    ...(pin ? { staff_pin_hash: pin.pinHash } : {}),
    ...(publish ? { delivery_published_at: now } : {}),
    updated_at: now,
  };
  const query = db.from("person_select_events").update(patch).eq("id", eventId);
  if (body.publish === true || body.brand_settings !== undefined || staffSettings) query.eq("delivery_mode", event.delivery_mode);
  if (updatesBrand && typeof event.updated_at === "string") query.eq("updated_at", event.updated_at);
  if (publish) query.is("delivery_published_at", null);
  if (pin) {
    if (event.staff_pin_hash) query.eq("staff_pin_hash", event.staff_pin_hash);
    else query.is("staff_pin_hash", null);
  }
  const { data, error } = await query.select<string, SettingsRow>(supportsStaff ? `${settingsFields},staff_label_value,staff_pin_hash` : settingsFields).maybeSingle();
  if (error) return Response.json({ ok: false, error: "갤러리 설정을 저장하지 못했습니다." }, { status: 400 });
  if (!data) return Response.json({ ok: false, error: "설정이 변경되었습니다. 새로고침한 뒤 다시 시도해 주세요." }, { status: 409 });
  return Response.json({ ok: true, settings: personSelectAdminEvent(data), ...(pin ? { staffPin: pin.pin } : {}) },
    { headers: { "Cache-Control": "private, no-store" } });
}
