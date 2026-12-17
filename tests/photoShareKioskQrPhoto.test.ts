import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/photo-share/kiosk/public/[projectSlug]/photo/[photoId]/route";
import { getSupabaseAdmin } from "@/lib/supabase";

vi.mock("next/cache", () => ({ unstable_cache: (load: unknown) => load }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: vi.fn() }));

const projectId = "f64d2902-1111-4000-8000-111111111111";
const photoId = "f64d2902-2222-4000-8000-222222222222";
const assetId = "f64d2902-3333-4000-8000-333333333333";
const logoId = "f64d2902-4444-4000-8000-444444444444";
const slug = "kearney";
const relativeUrl = "/api/photo-share/kiosk/public/" + slug + "/photo/" + photoId;
const photoBase = projectId + "/photos/" + assetId;
const originalPath = photoBase + "/preview.jpg";
const thumbnailPath = photoBase + "/thumb.jpg";
const logoPath = projectId + "/logos/" + logoId + ".webp";
const directUrl = (path: string) => "https://storage.example.test/storage/v1/object/sign/photo-kiosk/" + path + "?token=signed";

function fixture({ qr = true, missingPhoto = false, missingPaths = [] as string[], fileName = "기념 사진.png" } = {}) {
  const createSignedUrls = vi.fn(async (paths: string[]) => ({
    data: paths.map((path) => ({
      path, signedUrl: missingPaths.includes(path) ? null : directUrl(path),
      error: missingPaths.includes(path) ? "Object not found" : null,
    })),
    error: null,
  }));
  const kiosk_projects = {
    id: projectId, slug, event_name: "Kearney", brand_color: "#000000",
    photo_qr_enabled: qr, logo_asset_id: logoId, upload_token_hash: "hidden",
  };
  const photo = { id: photoId, asset_id: assetId, file_name: fileName, ocr_text: "hidden", kiosk_projects };
  const eq = vi.fn().mockReturnThis();
  const select = vi.fn().mockReturnThis();
  const from = vi.fn(() => ({
    select, eq, maybeSingle: async () => ({ data: !qr || missingPhoto ? null : photo, error: null }),
  }));
  const download = vi.fn();
  const bucket = vi.fn(() => ({ createSignedUrls, download }));
  vi.mocked(getSupabaseAdmin).mockReturnValue({
    from, storage: { from: bucket },
  } as unknown as ReturnType<typeof getSupabaseAdmin>);
  return { from, select, eq, bucket, createSignedUrls, download };
}

function lookup(query = "", id = photoId, projectSlug = slug) {
  return GET(new NextRequest("https://example.test" + relativeUrl + query), {
    params: Promise.resolve({ projectSlug, photoId: id }),
  });
}

beforeEach(() => vi.resetAllMocks());

describe("the public kiosk photo QR", () => {
  it("returns direct, long-lived signed URLs scoped to one photo and its enabled project", async () => {
    const { eq, select, from, createSignedUrls, download } = fixture();
    const response = await lookup();
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      ok: true, event_name: "Kearney", brand_color: "#000000", logo_url: directUrl(logoPath),
      photo: { id: photoId, file_name: "기념 사진.jpg", preview_url: directUrl(thumbnailPath), image_url: directUrl(originalPath), download_url: expect.any(String) },
    });
    expect(new URL(body.photo.download_url).searchParams.get("download")).toBe("기념 사진.jpg");
    expect(new URL(body.photo.image_url).searchParams.has("download")).toBe(false);
    expect(from.mock.calls).toEqual([["kiosk_photos"]]);
    expect(select).toHaveBeenCalledWith("id,file_name,asset_id,kiosk_projects!inner(id,event_name,brand_color,logo_asset_id)");
    expect(eq.mock.calls).toEqual([["id", photoId], ["kiosk_projects.slug", slug], ["kiosk_projects.photo_qr_enabled", true]]);
    expect(createSignedUrls).toHaveBeenCalledOnce();
    expect(createSignedUrls).toHaveBeenCalledWith([thumbnailPath, originalPath, logoPath], 172_800);
    expect(download).not.toHaveBeenCalled();
  });

  it("redirects previous view and download URLs to storage without proxying the original", async () => {
    const { download, bucket } = fixture({ fileName: "기념 사진.JPG" });
    const view = await lookup("?image=1");
    expect(view.status).toBe(302);
    expect(view.headers.get("location")).toBe(directUrl(originalPath));
    expect(view.headers.get("cache-control")).toBe("private, no-store");
    expect(await view.text()).toBe("");
    const attachment = await lookup("?download=1");
    expect(attachment.status).toBe(302);
    const target = new URL(attachment.headers.get("location")!);
    expect(target.pathname).toBe(new URL(directUrl(originalPath)).pathname);
    expect(target.searchParams.get("download")).toBe("기념 사진.JPG");
    expect(download).not.toHaveBeenCalled();
    expect(bucket).toHaveBeenCalledWith("photo-kiosk");
  });

  it("does not sign storage URLs for disabled QR, unrelated UUIDs, or ordinal IDs", async () => {
    const disabled = fixture({ qr: false });
    expect((await lookup("?download=1")).status).toBe(404);
    expect(disabled.bucket).not.toHaveBeenCalled();

    const unrelated = fixture({ missingPhoto: true });
    expect((await lookup()).status).toBe(404);
    expect((await lookup("?download=1")).status).toBe(404);
    expect(unrelated.bucket).not.toHaveBeenCalled();
    unrelated.from.mockClear();
    expect((await lookup("", "37")).status).toBe(404);
    expect((await lookup("", photoId, "wrong slash/")).status).toBe(404);
    expect(unrelated.from).not.toHaveBeenCalled();
  });

  it("rejects an unavailable original and falls back gracefully if only a thumbnail or logo is absent", async () => {
    fixture({ missingPaths: [originalPath] });
    expect((await lookup()).status).toBe(404);
    expect((await lookup("?download=1")).status).toBe(404);
    fixture({ missingPaths: [thumbnailPath, logoPath] });
    const result = await (await lookup()).json();
    expect(result.photo.preview_url).toBe(directUrl(originalPath));
    expect(result.logo_url).toBe(null);
  });
});
