import { NextRequest, NextResponse } from "next/server";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH } from "@/app/api/photo-share/kiosk/[projectId]/route";
import { GET as getMedia } from "@/app/api/photo-share/kiosk/public/[projectSlug]/media/[photoId]/route";
import { setKioskAdminSession } from "@/lib/photo-share/kiosk/adminSession";

const { getSupabaseAdmin } = vi.hoisted(() => ({ getSupabaseAdmin: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin }));

const projectId = "10000000-0000-4000-8000-000000000011";
const logoId = "10000000-0000-4000-8000-000000000012";
const backgroundId = "10000000-0000-4000-8000-000000000013";
const landscapeId = "10000000-0000-4000-8000-000000000014";
const logoPath = `${projectId}/logos/${logoId}.webp`;
const backgroundPath = `${projectId}/backgrounds/${backgroundId}.webp`;
const landscapePath = `${projectId}/landscape-backgrounds/${landscapeId}.webp`;

function fixtureDb(gridModeEnabled = false) {
  const project = {
    id: projectId, logo_asset_id: logoId, grid_background_asset_id: backgroundId,
    grid_landscape_background_asset_id: landscapeId, grid_mode_enabled: gridModeEnabled,
  };
  const write = {
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn(),
  };
  const projects = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: project, error: null }),
    update: vi.fn().mockImplementation((changes: object) => {
      write.maybeSingle.mockResolvedValue({ data: { ...project, ...changes }, error: null });
      return write;
    }),
  };
  const upload = vi.fn().mockResolvedValue({ error: null });
  const remove = vi.fn().mockResolvedValue({ error: null });
  const download = vi.fn().mockResolvedValue({ data: new Blob(["image"]), error: null });
  const storageFrom = vi.fn(() => ({ upload, remove, download }));
  getSupabaseAdmin.mockReturnValue({ from: () => projects, storage: { from: storageFrom } });
  return { projects, write, upload, remove, download, storageFrom };
}

function settingsForm() {
  const form = new FormData();
  form.set("title", "Metanet");
  form.set("event_name", "Metanet 2026");
  return form;
}

async function replacementImage() {
  const image = await sharp({
    create: { width: 2, height: 2, channels: 3, background: "#eeeeee" },
  }).png().toBuffer();
  return new File([new Uint8Array(image)], "replacement.png", { type: "image/png" });
}

function kioskCookie() {
  const response = new NextResponse();
  setKioskAdminSession(response, true);
  const cookie = response.cookies.get("pc_kiosk_admin")!;
  return `pc_kiosk_admin=${cookie.value}`;
}

function saveSettings(form: FormData, cookie = kioskCookie()) {
  const request = new NextRequest(`https://example.test/api/photo-share/kiosk/${projectId}`, {
    method: "PATCH",
    headers: { cookie },
    body: form,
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

describe.each([
  { photoId: "background", asset: backgroundId, path: backgroundPath },
  { photoId: "landscape-background", asset: landscapeId, path: landscapePath },
])("kiosk $photoId preview", ({ photoId, asset, path }) => {
  const url = `https://example.test/api/photo-share/kiosk/public/metanet/media/${photoId}?v=${asset}`;
  const context = { params: Promise.resolve({ projectSlug: "metanet", photoId }) };

  it("requires an admin session when the public grid is disabled", async () => {
    const { download } = fixtureDb();
    const anonymous = await getMedia(new NextRequest(url), context);
    expect(anonymous.status).toBe(404);
    expect(download).not.toHaveBeenCalled();

    for (const cookie of [kioskCookie(), "pc_admin_session=active"]) {
      download.mockClear();
      const preview = await getMedia(new NextRequest(url, { headers: { cookie } }), context);
      expect(preview.status).toBe(200);
      expect(preview.headers.get("cache-control")).toBe("private, no-store");
      expect(download).toHaveBeenCalledExactlyOnceWith(path);
    }
  });

  it("still serves versioned background images to the public when the grid is enabled", async () => {
    const { download } = fixtureDb(true);
    const response = await getMedia(new NextRequest(url), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, max-age=3600, immutable");
    expect(download).toHaveBeenCalledExactlyOnceWith(path);
  });
});

describe("kiosk settings images", () => {
  it.each(["", "pc_admin_session=expired", "pc_kiosk_admin=fake"])("rejects an unauthenticated image removal (%s)", async (cookie) => {
    const form = settingsForm();
    form.set("remove_logo", logoId);
    expect((await saveSettings(form, cookie)).status).toBe(401);
    expect(getSupabaseAdmin).not.toHaveBeenCalled();
  });

  it.each([
    { session: "signed kiosk session", cookie: undefined },
    { session: "Olivia admin session", cookie: "pc_admin_session=active" },
  ])("removes project images after a single guarded update and accepts an empty file input ($session)", async ({ cookie }) => {
    const { projects, write, upload, remove, storageFrom } = fixtureDb();
    const form = settingsForm();
    form.set("remove_logo", logoId);
    form.set("remove_grid_background", backgroundId);
    form.set("remove_grid_landscape_background", landscapeId);
    form.set("logo", new File([], ""));
    const response = await saveSettings(form, cookie);
    expect(await response.json()).toMatchObject({
      ok: true, project: { logo_asset_id: null, grid_background_asset_id: null, grid_landscape_background_asset_id: null },
    });
    expect(projects.update).toHaveBeenCalledTimes(1);
    expect(write.eq.mock.calls).toEqual([
      ["id", projectId], ["logo_asset_id", logoId], ["grid_background_asset_id", backgroundId],
      ["grid_landscape_background_asset_id", landscapeId],
    ]);
    expect(upload).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledExactlyOnceWith([logoPath, backgroundPath, landscapePath]);
    expect(storageFrom).toHaveBeenCalledWith("photo-kiosk");
    expect(write.maybeSingle.mock.invocationCallOrder[0]).toBeLessThan(remove.mock.invocationCallOrder[0]);
  });

  it("removes the logo and replaces the background in one guarded update", async () => {
    const { projects, write, upload, remove } = fixtureDb();
    const form = settingsForm();
    form.set("remove_logo", logoId);
    form.set("grid_background", await replacementImage());
    const response = await saveSettings(form);
    const { ok, project } = await response.json();
    expect(ok).toBe(true);
    expect(project.logo_asset_id).toBeNull();
    expect(project.grid_background_asset_id).not.toBe(backgroundId);
    expect(upload.mock.calls[0]?.[0]).toBe(`${projectId}/backgrounds/${project.grid_background_asset_id}.webp`);
    expect(projects.update).toHaveBeenCalledTimes(1);
    expect(write.eq.mock.calls).toEqual([
      ["id", projectId], ["logo_asset_id", logoId], ["grid_background_asset_id", backgroundId],
    ]);
    expect(remove).toHaveBeenCalledExactlyOnceWith([logoPath, backgroundPath]);
  });

  it("stores a versioned landscape WebP and retires the previous asset after the guarded update", async () => {
    const { write, upload, remove } = fixtureDb(true);
    const form = settingsForm();
    form.set("grid_landscape_background", await replacementImage());
    const response = await saveSettings(form);
    const { ok, project } = await response.json();
    expect(ok).toBe(true);
    expect(project.grid_landscape_background_asset_id).not.toBe(landscapeId);
    expect(upload.mock.calls[0]?.[0]).toBe(`${projectId}/landscape-backgrounds/${project.grid_landscape_background_asset_id}.webp`);
    expect(write.eq).toHaveBeenCalledWith("grid_landscape_background_asset_id", landscapeId);
    expect(remove).toHaveBeenCalledExactlyOnceWith([landscapePath]);
  });

  it("checks the combined request size before staging any of the three image uploads", async () => {
    const { projects, upload } = fixtureDb(true);
    const form = settingsForm();
    const image = new File([new Uint8Array(1_350_000)], "image.png", { type: "image/png" });
    for (const name of ["logo", "grid_background", "grid_landscape_background"]) form.set(name, image);
    expect((await saveSettings(form)).status).toBe(413);
    expect(upload).not.toHaveBeenCalled();
    expect(projects.update).not.toHaveBeenCalled();
  });

  it("retries transient cleanup of a retired image", async () => {
    const { remove } = fixtureDb();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    remove.mockResolvedValueOnce({ error: { message: "storage offline" } });
    const form = settingsForm();
    form.set("remove_grid_background", backgroundId);
    expect((await saveSettings(form)).status).toBe(200);
    expect(remove.mock.calls).toEqual([[[backgroundPath]], [[backgroundPath]]]);
  });

  it.each([
    ["malformed UUID", "invalid", false, 400],
    ["an upload for the same image", logoId, true, 400],
    ["an outdated UUID", backgroundId, false, 409],
  ] as const)("rejects %s before uploads or writes", async (_reason, expected, replaceLogo, status) => {
    const { projects, upload, remove } = fixtureDb();
    const form = settingsForm();
    form.set("remove_logo", expected);
    form.set(replaceLogo ? "logo" : "grid_background", await replacementImage());
    expect((await saveSettings(form)).status).toBe(status);
    expect(projects.update).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("discards only the staged image if another save changed a guarded pointer", async () => {
    const { write, upload, remove } = fixtureDb();
    write.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    const form = settingsForm();
    form.set("remove_logo", logoId);
    form.set("grid_background", await replacementImage());
    const response = await saveSettings(form);
    expect(response.status).toBe(409);
    const staged = upload.mock.calls[0]?.[0];
    expect(staged).toEqual(expect.any(String));
    expect(staged).not.toBe(backgroundPath);
    expect(remove).toHaveBeenCalledExactlyOnceWith([staged]);
  });

  it("keeps existing and staged images when the database outcome is unclear", async () => {
    const { write, upload, remove } = fixtureDb();
    write.maybeSingle.mockResolvedValueOnce({ data: null, error: { message: "offline" } });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const form = settingsForm();
    form.set("remove_logo", logoId);
    form.set("grid_background", await replacementImage());
    expect((await saveSettings(form)).status).toBe(503);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });
});
