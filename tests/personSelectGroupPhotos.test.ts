import { NextRequest } from "next/server";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH, POST } from "@/app/api/person-select/[eventId]/group-photos/route";
import { GET } from "@/app/api/pick/[eventSlug]/group-photos/[photoId]/route";
import {
  listPersonSelectGroupPhotoPaths, loadPersonSelectGroupPhotos,
  personSelectGroupPhotoFileName, personSelectGroupPhotoId, personSelectGroupPhotoPath,
} from "@/lib/person-select/groupPhotos";
import { isAdminSession } from "@/lib/passkey";
import { getPublicSessionContext, signedImageUrls } from "@/lib/person-select/server";
import { getSupabaseAdmin } from "@/lib/supabase";

vi.mock("@/lib/passkey", () => ({ isAdminSession: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: vi.fn() }));
vi.mock("@/lib/person-select/server", () => ({
  ensurePersonSelectBucket: vi.fn(),
  getPublicSessionContext: vi.fn(),
  signedImageUrls: vi.fn(),
  PERSON_SELECT_BUCKET: "person-select",
}));

const eventId = "10000000-0000-4000-8000-000000000001";
const anotherEvent = "10000000-0000-4000-8000-000000000002";
const slug = "existing-project";
const relativePath = "단체사진/두번째 폴더/단체 1.JPG";
const photoId = personSelectGroupPhotoId(relativePath);
const original = personSelectGroupPhotoPath(eventId, "original", photoId);
const preview = personSelectGroupPhotoPath(eventId, "preview", photoId);
const thumbnail = personSelectGroupPhotoPath(eventId, "thumbnail", photoId);
const adminContext = { params: Promise.resolve({ eventId }) };
const downloadContext = { params: Promise.resolve({ eventSlug: slug, photoId }) };

function fixture(event = { delivery_mode: "review", access_mode: "individual" }) {
  const objects = new Map<string, Blob>();
  const bucket = {
    list: vi.fn(async (folder: string) => ({
      data: [...objects.keys()].filter((key) => key.startsWith(folder + "/"))
        .map((key) => ({ id: "storage-id", name: key.slice(folder.length + 1) })),
      error: null,
    })),
    exists: vi.fn(async (path: string) => ({
      data: objects.has(path), error: objects.has(path) ? null : { status: 400, statusCode: "404" },
    })),
    createSignedUploadUrl: vi.fn().mockResolvedValue({ data: { token: "ticket" }, error: null }),
    createSignedUrl: vi.fn().mockResolvedValue({ data: { signedUrl: "https://storage.example/photo" }, error: null }),
    download: vi.fn(async (path: string) => ({ data: objects.get(path), error: null })),
    upload: vi.fn(async (path: string, bytes: Buffer) => {
      objects.set(path, new Blob([Uint8Array.from(bytes)]));
      return { error: null };
    }),
    remove: vi.fn(async (paths: string[]) => {
      paths.forEach((path) => objects.delete(path));
      return { error: null };
    }),
  };
  const db = {
    storage: { from: vi.fn(() => bucket) },
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: event, error: null }),
    })),
  } as unknown as ReturnType<typeof getSupabaseAdmin>;
  vi.mocked(getSupabaseAdmin).mockReturnValue(db);
  vi.mocked(signedImageUrls).mockImplementation(async (paths) =>
    new Map(paths.map((path) => [path, "https://storage.example/" + path])),
  );
  return { db, objects, bucket };
}

function uploadRequest(method: "POST" | "PATCH", size: number, path = relativePath) {
  return new NextRequest("https://olivia.example/api/person-select/" + eventId + "/group-photos", {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ relativePath: path, size }),
  });
}

function customerRequest() {
  return new NextRequest("https://olivia.example/api/pick/" + slug + "/group-photos/" + photoId);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(isAdminSession).mockReturnValue(true);
});

describe("shared group photos on the existing individual project", () => {
  it("uses separate stable keys for nested paths, accepts Korean names, and rejects unsafe paths", () => {
    expect(personSelectGroupPhotoFileName(photoId)).toBe("단체 1.JPG");
    expect(personSelectGroupPhotoId(relativePath.normalize("NFD"))).toBe(photoId);
    expect(personSelectGroupPhotoId("다른 폴더/단체 1.JPG")).not.toBe(photoId);
    expect(() => personSelectGroupPhotoId("folder/../private.jpg")).toThrow();
    expect(personSelectGroupPhotoFileName("../other.jpg")).toBeNull();
  });

  it("issues a private upload ticket, stages originals, and lists each file after preview generation", async () => {
    const { db, objects, bucket } = fixture();
    const jpeg = await sharp({
      create: { width: 32, height: 24, channels: 3, background: "red" },
    }).jpeg().toBuffer();
    expect(await (await POST(uploadRequest("POST", jpeg.length), adminContext)).json()).toEqual({
      ok: true, status: "upload", bucket: "person-select", storagePath: original, token: "ticket",
    });
    objects.set(original, new Blob([Uint8Array.from(jpeg)]));
    expect(await loadPersonSelectGroupPhotos(db, eventId, slug)).toEqual([]);
    expect(await (await POST(uploadRequest("POST", jpeg.length), adminContext)).json()).toEqual({ ok: true, status: "ready" });
    expect(await (await PATCH(uploadRequest("PATCH", jpeg.length), adminContext)).json()).toEqual({ ok: true, status: "saved" });
    expect(bucket.upload.mock.calls.map(([path]) => path)).toEqual([preview, thumbnail]);
    expect(Buffer.from(await objects.get(original)!.arrayBuffer())).toEqual(jpeg);
    expect(await listPersonSelectGroupPhotoPaths(db, eventId)).toEqual([original, preview, thumbnail]);
    expect(await loadPersonSelectGroupPhotos(db, eventId, slug)).toEqual([{
      id: photoId, fileName: "단체 1.JPG", thumbnailUrl: "https://storage.example/" + thumbnail,
      previewUrl: "https://storage.example/" + preview, downloadUrl: "/api/pick/" + slug + "/group-photos/" + photoId,
    }]);
    expect(await loadPersonSelectGroupPhotos(db, anotherEvent, slug)).toEqual([]);
    expect(await (await POST(uploadRequest("POST", jpeg.length), adminContext)).json()).toEqual({ ok: true, status: "existing" });
  });

  it("blocks admin-less and mismatched projects and removes staged invalid originals", async () => {
    const { objects, bucket } = fixture();
    vi.mocked(isAdminSession).mockReturnValueOnce(false);
    expect((await POST(uploadRequest("POST", 3), adminContext)).status).toBe(401);
    expect(bucket.createSignedUploadUrl).not.toHaveBeenCalled();
    expect((await POST(uploadRequest("POST", 3, "folder/../private.jpg"), adminContext)).status).toBe(400);
    objects.set(original, new Blob(["abc"]));
    expect((await PATCH(uploadRequest("PATCH", 3), adminContext)).status).toBe(415);
    expect(objects.has(original)).toBe(false);
    fixture({ delivery_mode: "gallery", access_mode: "individual" });
    expect((await POST(uploadRequest("POST", 3), adminContext)).status).toBe(404);
  });

  it("signs the attachment only within the project authorized by the customer's existing session", async () => {
    const { objects, bucket } = fixture();
    const context = (id: string) => ({ event: { id } }) as NonNullable<Awaited<ReturnType<typeof getPublicSessionContext>>>;
    objects.set(thumbnail, new Blob());
    vi.mocked(getPublicSessionContext).mockResolvedValueOnce(null).mockResolvedValueOnce(context(anotherEvent))
      .mockResolvedValueOnce(context(eventId));
    expect((await GET(customerRequest(), downloadContext)).status).toBe(401);
    expect((await GET(customerRequest(), downloadContext)).status).toBe(404);
    expect(bucket.createSignedUrl).not.toHaveBeenCalled();
    const response = await GET(customerRequest(), downloadContext);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("https://storage.example/photo");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(bucket.createSignedUrl).toHaveBeenCalledWith(original, 300, { download: "단체 1.JPG" });
  });
});
