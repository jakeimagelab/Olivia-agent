import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/photo-share/kiosk/public/[projectSlug]/route";
import { getSupabaseAdmin } from "@/lib/supabase";
import { KIOSK_GRID_DEFAULTS } from "@/lib/photo-share/kiosk/types";
import { kioskProjectData, kioskUploadData } from "@/lib/photo-share/kiosk/validation";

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

describe("grid standby photo API", () => {
  it("uses two cells only when an administrator marks a photo as a group", async () => {
    const server = await vi.importActual<typeof import("@/lib/photo-share/kiosk/server")>("@/lib/photo-share/kiosk/server");
    const photo = { file_name: "R5K01234-EVT.jpg", asset_id: "asset", grid_span: 2 };
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range: vi.fn().mockReturnThis(),
      overrideTypes: vi.fn().mockResolvedValue({ data: [
        { ...photo, id: "wide-person", grid_slot: 33, grid_span_override: null, width: 1600, height: 1200 },
        { ...photo, id: "group", grid_slot: 35, grid_span_override: 2 },
      ], error: null }),
    };
    vi.mocked(getSupabaseAdmin).mockReturnValue({ from: () => query } as unknown as ReturnType<typeof getSupabaseAdmin>);

    const photos = await server.listKioskPhotos("project", "", "metanet");
    expect(query.select).toHaveBeenCalledWith("id,file_name,asset_id,grid_slot,grid_span_override,width,height");
    expect(photos).toMatchObject([{ id: "wide-person", grid_span: 1, is_horizontal: true }, { id: "group", grid_span: 2 }]);
    expect(photos[1]).not.toHaveProperty("grid_span_override");
    const customized = await server.listKioskPhotos("project", "", "kearney", { ...KIOSK_GRID_DEFAULTS, grid_theme: "light" });
    expect(customized[0]).toMatchObject({ id: "wide-person", grid_span: 2, grid_slot: 33, is_horizontal: true });
  });

  it("serves grid positions and backdrop metadata without enabling mail", async () => {
    requireKioskProject.mockResolvedValue({
      id: "project", slug: "ihcf-2026", grid_mode_enabled: true, grid_slogan: "Smart Pivot 2027",
      grid_background_asset_id: "background", grid_landscape_background_asset_id: "landscape",
      event_name: "Metanet", search_enabled: true, mail_request_enabled: true,
    });
    listKioskPhotos.mockResolvedValue([{ id: "photo", file_name: "R5K01234-EVT.jpg", asset_id: "asset", grid_slot: 41, grid_span: 2 }]);
    const result = await GET(new NextRequest(url), context);
    expect(await result.json()).toMatchObject({
      ok: true, grid_mode_enabled: true, search_enabled: true, mail_request_enabled: false,
      grid_slogan: "Smart Pivot 2027", grid_background_asset_id: "background", grid_landscape_background_asset_id: "landscape",
      photos: [{ grid_slot: 41, grid_span: 2 }],
    });
    expect(listKioskPhotos).toHaveBeenCalledWith("project", "", "ihcf-2026", KIOSK_GRID_DEFAULTS);
    const post = await POST(new NextRequest(url, { method: "POST", body: "{}" }), context);
    expect(post.status).toBe(403);
  });

  it("omits finale background metadata when the public grid is disabled", async () => {
    requireKioskProject.mockResolvedValue({
      id: "project", grid_mode_enabled: false, grid_landscape_background_asset_id: "landscape",
    });
    const response = await GET(new NextRequest(url), context);
    expect(await response.json()).not.toHaveProperty("grid_landscape_background_asset_id");
  });

  it("validates configurable grid geometry and retains omitted controls on partial saves", () => {
    const form = new FormData();
    form.set("title", "Kearney");
    form.set("event_name", "Kearney Townhall");
    expect(kioskProjectData(form).grid_columns).toBeUndefined();
    const grid = {
      grid_columns: 9, grid_rows: 17, grid_center_column: 3, grid_center_row: 7,
      grid_center_width: 5, grid_center_height: 5, grid_theme: "light" as const,
      photo_enlarge_enabled: true, photo_qr_enabled: true,
    };
    for (const [key, value] of Object.entries(grid)) form.set(key, String(value));
    expect(kioskProjectData(form)).toMatchObject(grid);
    form.set("grid_center_column", "8");
    expect(() => kioskProjectData(form)).toThrow("가운데 블록");
    form.delete("grid_center_column");
    form.delete("grid_center_width");
    form.set("grid_columns", "5");
    expect(() => kioskProjectData(form, grid)).toThrow("가운데 블록");
    form.set("grid_columns", "0");
    expect(() => kioskProjectData(form)).toThrow("그리드");
  });

  it("accepts ingestion without an OCR result", () => {
    const form = new FormData();
    form.set("file_name", "PHOTO-1.JPG");
    form.set("match_status", "확인필요");
    expect(kioskUploadData(form)).toEqual({
      file_name: "PHOTO-1.JPG", ocr_text: "", matched_name: null, match_status: "확인필요",
    });
  });

  it("leaves settings absent on legacy project forms and validates the new grid fields", () => {
    const form = new FormData();
    form.set("title", "Metanet");
    form.set("event_name", "Metanet");
    expect(kioskProjectData(form).grid_mode_enabled).toBeUndefined();
    form.append("grid_mode_enabled", "false");
    form.append("grid_mode_enabled", "true");
    form.set("grid_slogan", "  Smart Pivot 2027  ");
    expect(kioskProjectData(form)).toMatchObject({ grid_mode_enabled: true, grid_slogan: "Smart Pivot 2027" });
  });
});
