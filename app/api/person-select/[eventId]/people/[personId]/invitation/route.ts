import { createHash } from "node:crypto";
import type { NextRequest } from "next/server";
import { gmailTransport } from "@/lib/mail/gmailTransport";
import { isAdminSession } from "@/lib/passkey";
import { eventIsLocked } from "@/lib/person-select/core";
import { isDeliveryExpired } from "@/lib/person-select/deliveries";
import { formatSeoulDeadline } from "@/lib/person-select/date";
import { INVITATION_MESSAGE_LIMIT, invitationText, isInvitationAddress, type PersonInvitation } from "@/lib/person-select/invitation";
import { isIndividualPersonSelectAccessAllowed } from "@/lib/person-select/projectSettings";
import type { PersonSelectCategory } from "@/lib/person-select/types";
import { getSupabaseAdmin } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = ["icn1"];

type Context = { params: Promise<{ eventId: string; personId: string }> };
const headers = { "Cache-Control": "private, no-store" };
function failure(status: number, error: string, uncertain = false) {
  return Response.json({ ok: false, error, uncertain }, { status, headers });
}

async function loadInvitation(request: NextRequest, context: Context): Promise<PersonInvitation | Response> {
  const { eventId, personId } = await context.params;
  const db = getSupabaseAdmin();
  const [project, recipient] = await Promise.all([
    db.from("person_select_events").select("id,title,slug,status,deadline_at,access_mode,delivery_mode,categories,delivery_retention_days").eq("id", eventId).maybeSingle(),
    db.from("person_select_people").select("id,display_name,login_name,pin_code,group_label,submitted_at,delivery_approved_at,delivery_retention_extended_until,delivery_files_purged_at").eq("event_id", eventId).eq("id", personId).maybeSingle(),
  ]);
  if (project.error || recipient.error) throw new Error("invitation lookup failed");
  const event = project.data;
  const person = recipient.data;
  if (!event || !person) return failure(404, "프로젝트에서 해당 고객을 찾을 수 없습니다.");
  if (!isIndividualPersonSelectAccessAllowed(event.access_mode) || event.delivery_mode === "gallery") {
    return failure(409, "개인별 로그인 방식의 사진프로젝트에서만 전달할 수 있습니다.");
  }
  if (event.status === "draft") return failure(409, "설정에서 프로젝트 상태를 ‘열림’으로 저장한 뒤 전달해 주세요.");
  if (!person.login_name?.trim() || !/^\d{4}$/.test(person.pin_code) || !event.slug) {
    return failure(409, "고객의 로그인 이름과 4자리 PIN, 프로젝트 주소를 확인해 주세요.");
  }

  const deliveries = await db.from("person_select_deliveries").select("id")
    .eq("event_id", eventId).eq("person_id", personId).is("delivery_kind", null).limit(1);
  if (deliveries.error) throw new Error("delivery lookup failed");
  const hasDelivery = !!deliveries.data?.length;
  if (hasDelivery && (person.delivery_files_purged_at || isDeliveryExpired({
    approvedAt: person.delivery_approved_at,
    retentionDays: event.delivery_retention_days ?? 30,
    extendedUntil: person.delivery_retention_extended_until,
  }))) return failure(409, "보정본 보관 기간이 지났습니다. 파일과 보관 기간을 확인해 주세요.");
  if (!hasDelivery) {
    if (event.status !== "open" || eventIsLocked(event)) return failure(409, "사진 선택이 마감됐습니다. 설정에서 상태와 마감일을 확인해 주세요.");
    const keys = (event.categories as PersonSelectCategory[]).map(({ key }) => key);
    const personal = keys.filter((key) => key !== "homeroom");
    const results = await Promise.all([
      ...(personal.length ? [db.from("person_select_images").select("id").eq("event_id", eventId)
        .eq("owner_person_id", personId).in("category_key", personal).limit(1)] : []),
      ...(person.group_label && keys.includes("homeroom") ? [db.from("person_select_images").select("id").eq("event_id", eventId)
        .eq("owner_group", person.group_label).eq("category_key", "homeroom").limit(1)] : []),
    ]);
    if (results.some(({ error }) => error)) throw new Error("photo lookup failed");
    if (!results.some(({ data }) => data?.length)) return failure(409, "이 고객에게 보여 줄 사진을 먼저 올려 주세요.");
  }

  const base = new URL(process.env.NEXT_PUBLIC_BASE_URL || (process.env.NODE_ENV === "production" ? "https://olivia.photoclinic.kr" : request.nextUrl.origin));
  if (process.env.NODE_ENV === "production" && base.protocol !== "https:") return failure(503, "고객 접속 주소를 확인해 주세요.");
  const title = String(event.title).replace(/[\r\n]+/g, " ").trim();
  const preview = {
    personId: person.id,
    displayName: person.display_name,
    loginName: person.login_name,
    pin: String(person.pin_code),
    link: new URL(`/pick/${encodeURIComponent(event.slug)}`, base.origin).href,
    subject: `[${title}] ${hasDelivery ? "보정본" : "사진"} 확인 안내`,
    message: `안녕하세요, ${person.login_name}님.\n‘${title}’ ${hasDelivery ? "보정본" : "사진"}이 준비되었습니다.`,
    instructions: hasDelivery
      ? "로그인 후 보정본을 확인해 주세요."
      : person.submitted_at
        ? "로그인 후 제출하신 사진을 확인할 수 있습니다."
        : `원하는 사진을 모두 고른 뒤 보정 요청을 남기고 ‘확인’을 눌러 주세요.\n선택 마감 · ${formatSeoulDeadline(event.deadline_at)} (한국 시간)`,
  };
  return {
    ...preview,
    version: createHash("sha256").update(JSON.stringify([eventId, preview])).digest("hex"),
    mailAvailable: Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD),
  };
}

export async function GET(request: NextRequest, context: Context) {
  if (!isAdminSession(request)) return failure(401, "관리자 로그인이 필요합니다.");
  try {
    const invitation = await loadInvitation(request, context);
    return invitation instanceof Response ? invitation : Response.json({ ok: true, invitation }, { headers });
  } catch {
    return failure(503, "접속 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.");
  }
}

export async function POST(request: NextRequest, context: Context) {
  if (!isAdminSession(request)) return failure(401, "관리자 로그인이 필요합니다.");
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin && request.headers.get("sec-fetch-site") !== "same-origin") {
    return failure(403, "요청 주소를 확인해 주세요.");
  }
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return failure(415, "잘못된 요청입니다.");
  const body = await request.json().catch(() => null);
  if (body?.confirmed !== true) return failure(400, "받는 분과 주소를 확인해 주세요.");
  if (typeof body.to !== "string" || !isInvitationAddress(body.to)) return failure(400, "받는 이메일 주소를 하나만 입력해 주세요.");
  if (typeof body.message !== "string" || !body.message.trim() || body.message.length > INVITATION_MESSAGE_LIMIT) {
    return failure(400, "안내 내용을 확인해 주세요.");
  }
  const invitation = await loadInvitation(request, context).catch(() => null);
  if (!invitation) return failure(503, "접속 정보를 확인하지 못했습니다. 메일을 보내지 않았습니다.");
  if (invitation instanceof Response) return invitation;
  if (body.version !== invitation.version) return failure(409, "접속 정보가 변경됐습니다. 전달 창을 다시 열어 확인해 주세요.");
  if (!invitation.mailAvailable) return failure(503, "메일 발송 설정을 확인해 주세요.");
  const text = invitationText(invitation, body.message);
  try {
    const { user, client } = gmailTransport({ connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000 });
    const result = await client.sendMail({
      from: { name: process.env.GMAIL_FROM_NAME || "포토클리닉", address: user },
      to: body.to, subject: invitation.subject, text,
    });
    if (!result.accepted?.length) return failure(502, "메일 서버가 발송을 거절했습니다. 받는 주소를 확인해 주세요.");
    return Response.json({ ok: true }, { headers });
  } catch (cause) {
    const smtp = cause as { code?: string; responseCode?: number };
    if (smtp?.code === "EAUTH" || smtp?.code === "EENVELOPE" || Number(smtp?.responseCode) >= 400) {
      return failure(502, "메일 서버가 발송을 거절했습니다. 받는 주소와 메일 설정을 확인해 주세요.");
    }
    return failure(502, "발송 결과를 확인하지 못했습니다. 다시 보내기 전에 보낸편지함을 확인해 주세요.", true);
  }
}
