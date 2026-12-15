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
const logoPath = `${projectId}/logos/${logoId}.webp`;
const backgroundPath = `${projectId}/backgrounds/${backgroundId}.webp`;

function fixtureDb(gridModeEnabled = false) {
  const project = {
    id: projectId, logo_asset_id: logoId, grid_background_asset_id: backgroundId, grid_mode_enabled: gridModeEnabled,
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

function kioskCookie(signed: boolean) {
  const response = new NextResponse();
  if (signed) setKioskAdminSession(response, true);
  const cookie = response.cookies.get("pc_kiosk_admin");
  return cookie ? `pc_kiosk_admin=${cookie.value}` : "pc_admin_session=active";
}

function saveSettings(form: FormData, signed = true) {
  const request = new NextRequest(`https://example.test/api/photo-share/kiosk/${projectId}`, {
    method: "PATCH",
    headers: { cookie: kioskCookie(signed) },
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

describe("kiosk settings background preview", () => {
  const url = `https://example.test/api/photo-share/kiosk/public/metanet/media/background?v=${backgroundId}`;
  const context = { params: Promise.resolve({ projectSlug: "metanet", photoId: "background" }) };

  it("requires a signed kiosk admin session when the public grid is disabled", async () => {
    const { download } = fixtureDb();
    const anonymous = await getMedia(new NextRequest(url, { headers: { cookie: kioskCookie(false) } }), context);
    expect(anonymous.status).toBe(404);
    expect(download).not.toHaveBeenCalled();

    const preview = await getMedia(new NextRequest(url, { headers: { cookie: kioskCookie(true) } }), context);
    expect(preview.status).toBe(200);
    expect(preview.headers.get("cache-control")).toBe("private, no-store");
    expect(download).toHaveBeenCalledExactlyOnceWith(backgroundPath);
  });

  it("still serves versioned background images to the public when the grid is enabled", async () => {
    const { download } = fixtureDb(true);
    const response = await getMedia(new NextRequest(url), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, max-age=3600, immutable");
    expect(download).toHaveBeenCalledExactlyOnceWith(backgroundPath);
  });
});

describe("kiosk settings images", () => {
  it("requires the signed kiosk admin session to remove an image", async () => {
    const form = settingsForm();
    form.set("remove_logo", logoId);
    expect((await saveSettings(form, false)).status).toBe(401);
    expect(getSupabaseAdmin).not.toHaveBeenCalled();
  });

  it("removes both images after a single guarded update and accepts an empty file input", async () => {
    const { projects, write, upload, remove, storageFrom } = fixtureDb();
    const form = settingsForm();
    form.set("remove_logo", logoId);
    form.set("remove_grid_background", backgroundId);
    form.set("logo", new File([], ""));
    const response = await saveSettings(form);
    expect(await response.json()).toMatchObject({
      ok: true, project: { logo_asset_id: null, grid_background_asset_id: null },
    });
    expect(projects.update).toHaveBeenCalledTimes(1);
    expect(write.eq.mock.calls).toEqual([
      ["id", projectId], ["logo_asset_id", logoId], ["grid_background_asset_id", backgroundId],
    ]);
    expect(upload).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledExactlyOnceWith([logoPath, backgroundPath]);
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
