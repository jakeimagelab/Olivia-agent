import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/photo-share/kiosk/public/[projectSlug]/photo/[photoId]/route";
import { getSupabaseAdmin } from "@/lib/supabase";

vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: vi.fn() }));

const projectId = "f64d2902-1111-4000-8000-111111111111";
const photoId = "f64d2902-2222-4000-8000-222222222222";
const assetId = "f64d2902-3333-4000-8000-333333333333";
const slug = "kearney";
const relativeUrl = "/api/photo-share/kiosk/public/" + slug + "/photo/" + photoId;
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const path = projectId + "/photos/" + assetId + "/preview.jpg";

function fixture({ qr = true, absent = false } = {}) {
  const download = vi.fn().mockResolvedValue({ data: new Blob([jpeg]), error: null });
  const exists = vi.fn().mockResolvedValue({ data: true, error: null });
  const project = {
    id: projectId, slug, event_name: "Kearney", brand_color: "#000000",
    photo_qr_enabled: qr, logo_asset_id: null, upload_token_hash: "hidden",
  };
  const photo = { id: photoId, asset_id: assetId, file_name: "기념 사진.png", ocr_text: "hidden" };
  const eq = vi.fn().mockReturnThis();
  const select = vi.fn().mockReturnThis();
  const from = vi.fn((table: string) => ({
    select, eq, maybeSingle: async () => ({ data: table === "kiosk_projects" ? project : absent ? null : photo, error: null }),
  }));
  const bucket = vi.fn(() => ({ download, exists }));
  vi.mocked(getSupabaseAdmin).mockReturnValue({
    from, storage: { from: bucket },
  } as unknown as ReturnType<typeof getSupabaseAdmin>);
  return { from, select, eq, bucket, download, exists };
}

function lookup(query = "", id = photoId) {
  return GET(new NextRequest("https://example.test" + relativeUrl + query), {
    params: Promise.resolve({ projectSlug: slug, photoId: id }),
  });
}

beforeEach(() => vi.resetAllMocks());

describe("the public kiosk photo QR", () => {
  it("returns only public branding and URLs for one project-scoped UUID", async () => {
    const { eq, select, exists } = fixture();
    const response = await lookup();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true, event_name: "Kearney", brand_color: "#000000", logo_url: null,
      photo: { id: photoId, image_url: relativeUrl + "?image=1", download_url: relativeUrl + "?download=1" },
    });
    expect(select).toHaveBeenCalledWith("id,file_name,asset_id");
    expect(eq.mock.calls).toEqual([["slug", slug], ["project_id", projectId], ["id", photoId]]);
    expect(exists).toHaveBeenCalledOnce();
    expect(exists).toHaveBeenCalledWith(path);
  });

  it("serves the stored 2000px-size preview unchanged for view and attachment", async () => {
    const { download, bucket } = fixture();
    const view = await lookup("?image=1");
    expect(view.headers.get("content-disposition")).toBe("inline");
    expect(view.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await view.arrayBuffer())).toEqual(jpeg);
    const attachment = await lookup("?download=1");
    expect(attachment.headers.get("content-type")).toBe("image/jpeg");
    expect(attachment.headers.get("content-disposition")).toBe(
      "attachment; filename=\"photo.jpg\"; filename*=UTF-8''%EA%B8%B0%EB%85%90%20%EC%82%AC%EC%A7%84.jpg",
    );
    expect(new Uint8Array(await attachment.arrayBuffer())).toEqual(jpeg);
    expect(download.mock.calls).toEqual([[path], [path]]);
    expect(bucket).toHaveBeenCalledWith("photo-kiosk");
  });

  it("does not fetch storage for disabled QR, unrelated UUIDs, or ordinal IDs", async () => {
    const disabled = fixture({ qr: false });
    expect((await lookup("?download=1")).status).toBe(404);
    expect(disabled.from.mock.calls).toEqual([["kiosk_projects"]]);
    expect(disabled.bucket).not.toHaveBeenCalled();

    const unrelated = fixture({ absent: true });
    expect((await lookup()).status).toBe(404);
    expect((await lookup("?download=1")).status).toBe(404);
    expect(unrelated.bucket).not.toHaveBeenCalled();
    unrelated.from.mockClear();
    expect((await lookup("", "37")).status).toBe(404);
    expect(unrelated.from).not.toHaveBeenCalled();
  });

  it("returns a not-found response if the stored image disappeared", async () => {
    const { download, exists } = fixture();
    exists.mockResolvedValueOnce({ data: false, error: { statusCode: "NoSuchKey" } });
    download.mockResolvedValueOnce({ data: null, error: { statusCode: "NoSuchKey" } });
    expect((await lookup()).status).toBe(404);
    expect((await lookup("?download=1")).status).toBe(404);
  });
});
