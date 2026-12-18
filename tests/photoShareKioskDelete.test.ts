import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "@/app/api/photo-share/kiosk/[projectId]/route";
import { setKioskAdminSession } from "@/lib/photo-share/kiosk/adminSession";

const { getSupabaseAdmin } = vi.hoisted(() => ({ getSupabaseAdmin: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin }));

const projectId = "10000000-0000-4000-8000-000000000001";
const photoId = "10000000-0000-4000-8000-000000000002";
const assetId = "10000000-0000-4000-8000-000000000003";

function fixtureDb(result: { data: { asset_id: string } | null; error: { code: string } | null } = {
  data: { asset_id: assetId }, error: null,
}) {
  const remove = vi.fn().mockResolvedValue({ error: null });
  const photos = {
    delete: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue(result),
  };
  const project = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: { id: projectId }, error: null }),
  };
  getSupabaseAdmin.mockReturnValue({
    from: (table: string) => table === "kiosk_projects" ? project : photos,
    storage: { from: () => ({ remove }) },
  });
  return { photos, remove };
}

function deleteRequest(cookieHeader?: string) {
  const response = new NextResponse();
  setKioskAdminSession(response, true);
  const cookie = response.cookies.get("pc_kiosk_admin")!;
  const request = new NextRequest(`https://example.test/api/photo-share/kiosk/${projectId}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      cookie: cookieHeader ?? `pc_kiosk_admin=${cookie.value}`,
    },
    body: JSON.stringify({ action: "delete-photo", id: photoId }),
  });
  return PATCH(request, { params: Promise.resolve({ projectId }) });
}

beforeEach(() => {
  vi.stubEnv("ADMIN_PASSWORD", "test-password");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
  getSupabaseAdmin.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("kiosk photo deletion", () => {
  it.each(["", "pc_admin_session=expired", "pc_kiosk_admin=fake"])("rejects an unauthenticated deletion (%s)", async (cookie) => {
    expect((await deleteRequest(cookie)).status).toBe(401);
    expect(getSupabaseAdmin).not.toHaveBeenCalled();
  });

  it("leaves both stored images alone when a request prevents deletion", async () => {
    const { photos, remove } = fixtureDb({ data: null, error: { code: "23503" } });
    const response = await deleteRequest();
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "메일요청에 연결된 사진입니다." });
    expect(photos.eq.mock.calls).toEqual([["project_id", projectId], ["id", photoId]]);
    expect(remove).not.toHaveBeenCalled();
  });

  it.each([
    { session: "signed kiosk session", cookie: undefined },
    { session: "Olivia admin session", cookie: "pc_admin_session=active" },
  ])("removes both versions after the database confirms deletion ($session)", async ({ cookie }) => {
    const { photos, remove } = fixtureDb();
    const response = await deleteRequest(cookie);
    expect(await response.json()).toEqual({ ok: true, photoId, storagePending: false });
    expect(remove).toHaveBeenCalledWith([
      `${projectId}/photos/${assetId}/preview.jpg`,
      `${projectId}/photos/${assetId}/thumb.jpg`,
    ]);
    expect(photos.maybeSingle.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0]);
  });

  it("retries storage cleanup on a transient failure", async () => {
    const { remove } = fixtureDb();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    remove.mockResolvedValueOnce({ error: { message: "storage offline" } });
    const response = await deleteRequest();
    expect(await response.json()).toEqual({ ok: true, photoId, storagePending: false });
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it("reports that the storage copy remains if cleanup fails twice", async () => {
    const { remove } = fixtureDb();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    remove.mockResolvedValue({ error: { message: "storage offline" } });
    expect(await (await deleteRequest()).json()).toEqual({ ok: true, photoId, storagePending: true });
    expect(remove).toHaveBeenCalledTimes(2);
  });
});
