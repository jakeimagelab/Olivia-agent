import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/person-select/[eventId]/people/[personId]/invitation/route";
import { gmailTransport } from "@/lib/mail/gmailTransport";
import { isAdminSession } from "@/lib/passkey";
import { getSupabaseAdmin } from "@/lib/supabase";

vi.mock("@/lib/passkey", () => ({ isAdminSession: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: vi.fn() }));
vi.mock("@/lib/mail/gmailTransport", () => ({ gmailTransport: vi.fn() }));

const eventId = "11111111-1111-4111-8111-111111111111";
const personId = "22222222-2222-4222-8222-222222222222";
const otherId = "33333333-3333-4333-8333-333333333333";
const recipient = "guest@example.org";
const sender = "studio@example.org";
const context = { params: Promise.resolve({ eventId, personId }) };
const url = `https://studio.example.org/api/person-select/${eventId}/people/${personId}/invitation`;
const sendMail = vi.fn();
const project = {
  id: eventId, title: "촬영 안내 테스트", slug: "portrait-session", status: "open",
  deadline_at: "2099-12-31T23:59:59Z", access_mode: "individual", source_layout: "person-folders",
  categories: [{ key: "photo", label: "사진", pick: 4 }], customer_stage: "select",
};
const guest = {
  id: personId, event_id: eventId, display_name: "김하늘 원장", login_name: "김하늘",
  pin_code: "0017", group_label: null, submitted_at: null,
};
let event: typeof project;
let person: typeof guest;
let hasPhotos: boolean;
let hasDelivery: boolean;
const queries = new Map<string, URLSearchParams>();

function preview() {
  return GET(new NextRequest(url), context);
}

function send(body: Record<string, unknown>) {
  return POST(new NextRequest(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }), context);
}

async function invitation() {
  const response = await preview();
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  const data = await response.json();
  expect(data.ok).toBe(true);
  return data.invitation;
}

async function confirmedBody() {
  const { version } = await invitation();
  return { to: recipient, message: "첫 사진을 고른 뒤 나머지도 골라 주세요.", confirmed: true, version };
}

beforeEach(() => {
  vi.resetAllMocks();
  queries.clear();
  event = structuredClone(project);
  person = { ...guest };
  hasPhotos = true;
  hasDelivery = false;
  vi.stubEnv("NEXT_PUBLIC_BASE_URL", "https://studio.example.org");
  vi.stubEnv("GMAIL_USER", sender);
  vi.stubEnv("GMAIL_APP_PASSWORD", "test-only");
  vi.mocked(isAdminSession).mockReturnValue(true);
  sendMail.mockResolvedValue({ accepted: [recipient], rejected: [], messageId: "test-id" });
  vi.mocked(gmailTransport).mockReturnValue({ user: sender, client: { sendMail } } as unknown as ReturnType<typeof gmailTransport>);
  // Exercise the real query builder while keeping every request in this process.
  const db = createClient("https://db.invalid", "unused", { global: { fetch: async (input, init) => {
    if (init?.method !== "GET") throw new Error("Invitation requests must be read-only");
    const { pathname, searchParams: query } = new URL(String(input));
    const table = pathname.split("/").at(-1)!;
    queries.set(table, query);
    if (table === "person_select_events") return Response.json(query.get("id") === "eq." + event.id ? [event] : []);
    if (table === "person_select_people") {
      const match = query.get("event_id") === "eq." + person.event_id && query.get("id") === "eq." + person.id;
      return Response.json(match ? [person] : []);
    }
    if (table === "person_select_deliveries") return Response.json(hasDelivery ? [{ id: otherId }] : []);
    if (table === "person_select_images") return Response.json(hasPhotos ? [{ id: otherId }] : []);
    throw new Error("Unexpected invitation query");
  } } });
  vi.mocked(getSupabaseAdmin).mockReturnValue(db as ReturnType<typeof getSupabaseAdmin>);
});

afterEach(() => vi.unstubAllEnvs());

describe("individual photo project invitations", () => {
  it("checks the admin session before either lookup or delivery", async () => {
    vi.mocked(isAdminSession).mockReturnValue(false);
    expect((await preview()).status).toBe(401);
    expect((await send({ confirmed: true, to: recipient })).status).toBe(401);
    expect(getSupabaseAdmin).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("previews one person's current credentials separately from their public link", async () => {
    const draft = await invitation();
    expect(draft).toMatchObject({
      personId, displayName: guest.display_name, loginName: guest.login_name, pin: "0017", mailAvailable: true,
      subject: expect.any(String), message: expect.any(String), version: expect.any(String),
    });
    expect(draft.instructions.length).toBeGreaterThan(0);
    expect(draft.version.length).toBeGreaterThan(0);
    const link = new URL(draft.link);
    expect(link.origin).toBe("https://studio.example.org");
    expect(link.pathname).toBe("/pick/" + project.slug);
    expect(link.search + link.hash).toBe("");
    const photos = queries.get("person_select_images")!;
    expect(photos.get("event_id")).toBe("eq." + eventId);
    expect(photos.get("owner_person_id")).toBe("eq." + personId);
    expect(photos.get("category_key")).toBe("in.(photo)");
    expect(photos.get("limit")).toBe("1");
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("cannot look up a person from another project", async () => {
    person.event_id = otherId;
    const result = await preview();
    expect(result.status).toBe(404);
    expect(await result.text()).not.toContain(guest.pin_code);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it.each([
    ["gallery", { delivery_mode: "gallery" }], ["draft", { status: "draft" }], ["closed", { status: "closed" }],
    ["expired", { deadline_at: "2000-01-01T00:00:00Z" }], ["shared", { access_mode: "project_shared" }],
  ])("checks %s status again before sending", async (_, patch) => {
    const body = await confirmedBody();
    Object.assign(event, patch);
    for (const response of [await preview(), await send(body)]) {
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect(await response.text()).not.toContain(guest.pin_code);
    }
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("stops when the recipient no longer has photos", async () => {
    const body = await confirmedBody();
    hasPhotos = false;
    expect((await preview()).ok).toBe(false);
    expect((await send(body)).ok).toBe(false);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it.each([
    "", "invalid", "first@example.org,second@example.org", "first@example.org;second@example.org",
    "guest@example.org\r\nBcc: victim@example.org", ["first@example.org", "second@example.org"],
  ])("rejects non-single or unsafe address %j", async (to) => {
    expect((await send({ ...await confirmedBody(), to })).status).toBe(400);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it.each([undefined, false, "true"])("requires explicit confirmation (received %j)", async (confirmed) => {
    expect((await send({ ...await confirmedBody(), confirmed })).status).toBe(400);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("invalidates an earlier preview when the recipient's PIN changes", async () => {
    const body = await confirmedBody();
    person.pin_code = "0038";
    const response = await send(body);
    expect(response.status).toBe(409);
    const error = await response.text();
    expect(error).not.toContain(person.pin_code);
    expect(error).not.toContain(guest.pin_code);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("sends exactly one plain text message using the reviewed credentials and edited paragraph", async () => {
    const draft = await invitation();
    const message = "원하시는 사진을 골라 주세요.\n<보정 안내>도 확인해 주세요.";
    const response = await send({ to: recipient, message, confirmed: true, version: draft.version,
      subject: "forged subject", pin: "5555", link: "https://other.invalid", bcc: "others@example.org" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true });
    expect(sendMail).toHaveBeenCalledTimes(1);
    const [mail] = sendMail.mock.calls[0];
    expect(mail.to).toBe(recipient);
    expect(mail.cc).toBeUndefined();
    expect(mail.bcc).toBeUndefined();
    expect(mail.html).toBeUndefined();
    expect(mail.subject).toBe(draft.subject);
    expect(mail.text).not.toContain("https://other.invalid");
    expect(mail.text).not.toContain("5555");
    for (const value of [message, draft.link, guest.login_name, guest.pin_code]) expect(mail.text).toContain(value);
  });

  it("allows a new delivery notice after selection closes but invalidates the previous selection notice", async () => {
    const original = await confirmedBody();
    event.status = "closed";
    hasPhotos = false;
    hasDelivery = true;
    const delivery = await invitation();
    expect(delivery.instructions).toContain("보정본");
    const scope = queries.get("person_select_deliveries")!;
    expect(scope.get("event_id")).toBe("eq." + eventId);
    expect(scope.get("person_id")).toBe("eq." + personId);
    expect(scope.get("delivery_kind")).toBe("is.null");
    expect((await send(original)).status).toBe(409);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("does not announce expired or purged files as ready", async () => {
    hasDelivery = true;
    const body = await confirmedBody();
    Object.assign(person, { delivery_approved_at: "2000-01-01T00:00:00Z" });
    expect((await send(body)).status).toBe(409);
    Object.assign(person, { delivery_retention_extended_until: "2099-10-01T00:00:00Z" });
    expect((await preview()).ok).toBe(true);
    Object.assign(person, { delivery_files_purged_at: "2026-01-01T00:00:00Z" });
    expect((await send(body)).status).toBe(409);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("does not send without a configured account, while the preview remains available", async () => {
    vi.stubEnv("GMAIL_APP_PASSWORD", "");
    const draft = await invitation();
    expect(draft.mailAvailable).toBe(false);
    expect((await send({ to: recipient, message: draft.message, version: draft.version, confirmed: true })).status).toBe(503);
    expect(gmailTransport).not.toHaveBeenCalled();
  });

  it("rejects cross-origin and non-JSON requests before invoking the transport", async () => {
    const body = JSON.stringify(await confirmedBody());
    for (const [origin, type, status] of [
      ["https://unrelated.invalid", "application/json", 403],
      ["https://studio.example.org", "text/plain", 415],
    ] as const) {
      const result = await POST(new NextRequest(url, { method: "POST", headers: { origin, "content-type": type }, body }), context);
      expect(result.status).toBe(status);
    }
    expect(sendMail).not.toHaveBeenCalled();
  });

  it.each([" ", "a".repeat(1501)])("rejects an empty or overlong paragraph", async (message) => {
    expect((await send({ ...await confirmedBody(), message })).status).toBe(400);
    expect(sendMail).not.toHaveBeenCalled();
  });

  it("distinguishes a known rejection from an uncertain transport timeout", async () => {
    sendMail.mockResolvedValueOnce({ accepted: [], rejected: [recipient] });
    const result = await send(await confirmedBody());
    expect(result.status).toBe(502);
    expect(await result.json()).toMatchObject({ ok: false, uncertain: false });
    expect(sendMail).toHaveBeenCalledTimes(1);
  });

  it("does not expose private provider errors, recipient addresses or PINs", async () => {
    const body = await confirmedBody();
    sendMail.mockRejectedValueOnce(new Error(`smtp-internal-secret ${recipient} ${guest.pin_code}`));
    const response = await send(body);
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(502);
    const error = await response.text();
    expect(JSON.parse(error).uncertain).toBe(true);
    for (const secret of ["smtp-internal-secret", recipient, guest.pin_code]) expect(error).not.toContain(secret);
  });
});
