import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/photo-share/kiosk/public/[projectSlug]/route";
import { kioskProjectData } from "@/lib/photo-share/kiosk/validation";

const { requireKioskProject, listKioskPhotos, enforcePublicSelectionRateLimit } = vi.hoisted(() => ({
  requireKioskProject: vi.fn(),
  listKioskPhotos: vi.fn(),
  enforcePublicSelectionRateLimit: vi.fn(),
}));
vi.mock("@/lib/photo-share/kiosk/server", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/photo-share/kiosk/server")>(),
  requireKioskProject, listKioskPhotos,
}));
vi.mock("@/lib/select-gallery/publicSelectionServer", () => ({ enforcePublicSelectionRateLimit }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: vi.fn() }));

const url = "https://example.test/api/photo-share/kiosk/public/ihcf-2026";
const context = { params: Promise.resolve({ projectSlug: "ihcf-2026" }) };

beforeEach(() => {
  vi.resetAllMocks();
  requireKioskProject.mockResolvedValue({ id: "project", search_enabled: false, mail_request_enabled: false });
  listKioskPhotos.mockResolvedValue([{ id: "photo", file_name: "R5K01234-EVT.jpg", asset_id: "asset" }]);
});

describe("kiosk project features", () => {
  it("keeps the full gallery open and returns the flags while both features are off", async () => {
    const response = await GET(new NextRequest(url), context);
    expect(await response.json()).toMatchObject({
      ok: true, search_enabled: false, mail_request_enabled: false, photos: [{ id: "photo" }],
    });
    expect(listKioskPhotos).toHaveBeenCalledWith("project", "");
  });

  it("blocks a direct name query and returns the flags so open screens can reset", async () => {
    const response = await GET(new NextRequest(url + "?name=%EA%B9%80%ED%9D%A5%EA%B5%AC"), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "검색을 사용하지 않는 행사입니다.", search_enabled: false, mail_request_enabled: false,
    });
    expect(listKioskPhotos).not.toHaveBeenCalled();
    expect(enforcePublicSelectionRateLimit).not.toHaveBeenCalled();
  });

  it("blocks a direct mail request before reading the form or touching the database", async () => {
    const response = await POST(new NextRequest(url, { method: "POST", body: "{}" }), context);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "메일요청을 받지 않는 행사입니다." });
    expect(enforcePublicSelectionRateLimit).not.toHaveBeenCalled();
  });

  it("runs name search when enabled and includes its current feature state", async () => {
    requireKioskProject.mockResolvedValue({ id: "project", search_enabled: true, mail_request_enabled: false });
    const response = await GET(new NextRequest(url + "?name=test"), context);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ search_enabled: true, mail_request_enabled: false });
    expect(listKioskPhotos).toHaveBeenCalledWith("project", "test");
  });

  it("reads both settings and preserves existing values with older settings forms", () => {
    const fields = new FormData();
    fields.set("title", "IHCF");
    fields.set("event_name", "IHCF 2026");
    expect(kioskProjectData(fields).search_enabled).toBeUndefined();
    expect(kioskProjectData(fields).mail_request_enabled).toBeUndefined();

    fields.append("search_enabled", "false");
    fields.append("mail_request_enabled", "false");
    fields.append("mail_request_enabled", "true");
    expect(kioskProjectData(fields)).toMatchObject({ search_enabled: false, mail_request_enabled: true });
  });
});
