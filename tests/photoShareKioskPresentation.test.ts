import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as adminGet, POST as adminPost } from "@/app/api/photo-share/kiosk/[projectId]/presentation/route";
import { GET as publicGet } from "@/app/api/photo-share/kiosk/public/[projectSlug]/presentation/route";
import { setKioskAdminSession } from "@/lib/photo-share/kiosk/adminSession";

const { from, bucket } = vi.hoisted(() => ({ from: vi.fn(), bucket: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: () => ({ from, storage: { from: bucket } }) }));

const projectId = "92227039-867a-47fc-9805-dbcd87960808";
const otherId = "e13b086e-dead-4ea6-a2f7-66958da7075d";
const disabledId = "3c94782d-baef-4b02-82f9-24e888ac1a21";
const projects = [
  { id: projectId, slug: "event-one", grid_mode_enabled: true },
  { id: otherId, slug: "event-two", grid_mode_enabled: true },
  { id: disabledId, slug: "event-disabled", grid_mode_enabled: false },
];
const commands = new Map<string, Buffer>();
const upload = vi.fn(async (path: string, value: Buffer) => {
  commands.set(path, value);
  return { error: null };
});
const download = vi.fn(async (path: string) => {
  const document = commands.get(path);
  return document
    ? { data: new Blob([new Uint8Array(document)]), error: null }
    : { data: null, error: { statusCode: "404", message: "Object not found" } };
});

const root = "https://example.test/api/photo-share/kiosk";
const contextFor = (id = projectId) => ({ params: Promise.resolve({ projectId: id }) });
function getPublic(slug = "event-one") {
  return publicGet(new NextRequest(root + "/public/" + slug + "/presentation"), {
    params: Promise.resolve({ projectSlug: slug }),
  });
}

function signedCookie() {
  const response = new NextResponse();
  setKioskAdminSession(response, true);
  return "pc_kiosk_admin=" + response.cookies.get("pc_kiosk_admin")?.value;
}

function adminRequest(body?: unknown, cookie = signedCookie(), contentType = "application/json") {
  return new NextRequest(root + "/" + projectId + "/presentation", body === undefined ? {
    headers: { cookie },
  } : {
    method: "POST",
    headers: { cookie, "content-type": contentType },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
  vi.stubEnv("ADMIN_PASSWORD", "test-admin-password");
  commands.clear();
  upload.mockClear();
  download.mockClear();
  bucket.mockReset().mockImplementation((name: string) => {
    if (name !== "kiosk-presentation") throw new Error("Unexpected bucket " + name);
    return { upload, download };
  });
  from.mockReset().mockImplementation((table: string) => {
    if (table !== "kiosk_projects") throw new Error("Unexpected table " + table);
    return {
      select() {
        const filters = new Map<string, string | boolean>();
        const query = {
          eq(field: string, value: string | boolean) {
            filters.set(field, value);
            return query;
          },
          async maybeSingle() {
            const project = projects.find((item) =>
              [...filters].every(([field, value]) => item[field as keyof typeof item] === value),
            );
            return { data: project, error: null };
          },
        };
        return query;
      },
    };
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("remote kiosk presentation routes", () => {
  it("reports standby for a valid screen before any operator command", async () => {
    const response = await getPublic();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: true, mode: "standby", commandId: null });
    const second = await getPublic();
    expect(await second.json()).toEqual({ ok: true, mode: "standby", commandId: null });
    expect(download).toHaveBeenCalledWith(projectId + ".json", { cacheNonce: expect.any(String) }, { cache: "no-store" });
    expect(download.mock.calls[0]).not.toEqual(download.mock.calls[1]);
  });

  it("isolates commands per project, allows replay, and returns to standby", async () => {
    const first = await adminPost(adminRequest({ mode: "finale" }), contextFor());
    expect(first.status).toBe(200);
    const firstCommand = await first.json();
    expect(firstCommand).toEqual({ ok: true, mode: "finale", commandId: expect.any(String) });
    expect(upload).toHaveBeenCalledWith(projectId + ".json", expect.any(Buffer), {
      contentType: "application/json", cacheControl: "0", upsert: true,
    });
    expect(await (await getPublic()).json()).toEqual(firstCommand);
    expect(await (await adminGet(adminRequest(), contextFor())).json()).toEqual(firstCommand);
    expect(await (await getPublic("event-two")).json()).toEqual({ ok: true, mode: "standby", commandId: null });

    const replay = await (await adminPost(adminRequest({ mode: "finale" }), contextFor())).json();
    expect(replay.commandId).not.toBe(firstCommand.commandId);
    expect(await (await getPublic()).json()).toEqual(replay);

    const standby = await (await adminPost(adminRequest({ mode: "standby" }), contextFor())).json();
    expect(standby).toEqual({ ok: true, mode: "standby", commandId: expect.any(String) });
    expect(standby.commandId).not.toBe(replay.commandId);
    expect(await (await getPublic()).json()).toEqual(standby);
  });

  it("requires the signed operator cookie for reading or writing the controller endpoint", async () => {
    expect((await adminGet(adminRequest(undefined, ""), contextFor())).status).toBe(401);
    expect((await adminPost(adminRequest({ mode: "finale" }, "pc_kiosk_admin=fake"), contextFor())).status).toBe(401);
    expect(from).not.toHaveBeenCalled();
  });

  it("rejects missing or disabled screens and won't persist commands for them", async () => {
    expect((await getPublic("event-missing")).status).toBe(404);
    expect((await getPublic("event-disabled")).status).toBe(404);
    expect((await adminPost(adminRequest({ mode: "finale" }), contextFor(disabledId))).status).toBe(404);
    expect(upload).not.toHaveBeenCalled();
  });

  it("rejects malformed, cross-form, and oversized commands before accessing the DB", async () => {
    expect((await adminPost(adminRequest({ mode: "pause" }), contextFor())).status).toBe(400);
    expect((await adminPost(adminRequest({ mode: "finale", extra: "a".repeat(1024) }), contextFor())).status).toBe(413);
    expect((await adminPost(adminRequest({ mode: "finale" }, signedCookie(), "text/plain"), contextFor())).status).toBe(415);
    expect(from).not.toHaveBeenCalled();
  });
});

it("returns unavailable for storage permission or bucket errors rather than issuing a standby command", async () => {
  download.mockResolvedValueOnce({ data: null, error: { statusCode: "404", message: "Bucket not found" } });
  download.mockResolvedValueOnce({ data: null, error: { statusCode: "403", message: "Forbidden" } });
  for (let index = 0; index < 2; index++) {
    const response = await getPublic();
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty("mode");
  }
});
