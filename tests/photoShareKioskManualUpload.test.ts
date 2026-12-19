import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/photo-share/kiosk/[projectId]/photos/route";
import { setKioskAdminSession } from "@/lib/photo-share/kiosk/adminSession";

const { getSupabaseAdmin, storeKioskPhoto, removeKioskAssets } = vi.hoisted(() => ({
  getSupabaseAdmin: vi.fn(), storeKioskPhoto: vi.fn(), removeKioskAssets: vi.fn(),
}));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin }));
vi.mock("@/lib/photo-share/kiosk/images", async (load) => ({
  ...await load<typeof import("@/lib/photo-share/kiosk/images")>(), storeKioskPhoto, removeKioskAssets,
}));

const projectId = "10000000-0000-4000-8000-000000000001";
const params = Promise.resolve({ projectId });
const photo = { id: "photo-1", asset_id: "asset-1", grid_slot: 12 };
type Row = Omit<typeof photo, "grid_slot"> & { grid_slot: number | null };

function database(existing: Row | null = null) {
  const lookup = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: existing, error: null }),
  };
  const write = {
    select: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValue({ data: { ...photo, grid_slot: null }, error: null }),
  };
  const upsert = vi.fn().mockReturnValue(write);
  const project = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: { id: projectId, grid_mode_enabled: true }, error: null }),
  };
  const rpc = vi.fn().mockResolvedValue({ error: null });
  getSupabaseAdmin.mockReturnValue({ from: (table: string) => table === "kiosk_projects" ? project : { ...lookup, upsert }, rpc });
  return { lookup, write, upsert, rpc, project };
}

function request(fileName = "행사.JPG", authenticated = true) {
  const body = new FormData();
  body.set("file", new File(["example"], fileName, { type: "image/jpeg" }));
  const headers = new Headers();
  if (authenticated) {
    const response = new NextResponse();
    setKioskAdminSession(response, true);
    const cookie = response.cookies.get("pc_kiosk_admin")!;
    headers.set("cookie", cookie.name + "=" + cookie.value);
  }
  return POST(new NextRequest("https://example.test/api/photo-share/kiosk/" + projectId + "/photos", { method: "POST", headers, body }), { params });
}

beforeEach(() => {
  vi.stubEnv("ADMIN_PASSWORD", "test-password");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
  vi.clearAllMocks();
  storeKioskPhoto.mockResolvedValue({ width: 2000, height: 1333 });
  removeKioskAssets.mockResolvedValue(true);
});

describe("manual kiosk photo uploads", () => {
  it("requires an admin session before opening the project or reading the file", async () => {
    expect((await request("upload.jpg", false)).status).toBe(401);
    expect(getSupabaseAdmin).not.toHaveBeenCalled();
    expect(storeKioskPhoto).not.toHaveBeenCalled();
  });

  it("publishes a file with no OCR metadata or uploader token and assigns its screen position", async () => {
    const { lookup, upsert, rpc } = database();
    const response = await request();
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true, id: photo.id, added: true });
    expect(lookup.eq.mock.calls).toEqual([["project_id", projectId], ["file_name", "행사.JPG"]]);
    expect(upsert).toHaveBeenCalledWith({
      project_id: projectId, file_name: "행사.JPG", asset_id: expect.any(String), width: 2000, height: 1333,
      ocr_text: "", matched_name: null, match_status: "확인필요",
    }, { onConflict: "project_id,file_name", ignoreDuplicates: true });
    expect(rpc).toHaveBeenCalledWith("kiosk_assign_photo_grid_slot", { p_project_id: projectId, p_photo_id: photo.id });
  });

  it("skips an existing filename without replacing the image or its matched name", async () => {
    const { upsert, rpc } = database(photo);
    const response = await request();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, id: photo.id, added: false });
    expect(upsert).not.toHaveBeenCalled();
    expect(storeKioskPhoto).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("discards only its staged files when another upload wins the same filename", async () => {
    const { lookup, write, upsert } = database();
    write.maybeSingle.mockResolvedValue({ data: null, error: null });
    lookup.maybeSingle.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: photo, error: null });
    const result = await request();
    expect(await result.json()).toEqual({ ok: true, id: photo.id, added: false });
    const asset = upsert.mock.calls[0][0].asset_id;
    expect(removeKioskAssets).toHaveBeenCalledWith(expect.anything(), [
      `${projectId}/photos/${asset}/preview.jpg`, `${projectId}/photos/${asset}/thumb.jpg`,
    ]);
  });

  it("finishes a pending grid assignment on retry without reuploading", async () => {
    const { rpc } = database({ ...photo, grid_slot: null });
    rpc.mockResolvedValueOnce({ error: { message: "temporarily unavailable" } });
    expect((await request()).status).toBe(503);
    const retry = await request();
    expect(retry.status).toBe(200);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(storeKioskPhoto).not.toHaveBeenCalled();
  });
});
