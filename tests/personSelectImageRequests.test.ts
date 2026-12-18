import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearPersonSelectImageRequestCache,
  fetchPersonSelectImagePage,
  fetchPersonSelectPreviewUrls,
} from "@/components/person-select/personSelectImageRequests";

describe("person select image requests", () => {
  beforeEach(() => clearPersonSelectImageRequestCache("event"));
  afterEach(() => vi.unstubAllGlobals());

  it("gets both signed URLs on mobile without mixing desktop, folder or pagination requests", async () => {
    const fetchMock = vi.fn(async (input: string) => {
      const params = new URL(input, "https://olivia.test").searchParams;
      return Response.json({ images: [{ id: "a", thumb_url: "thumb", preview_url: params.get("variant") === "both" ? "preview" : "" }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const mobile = () => fetchPersonSelectImagePage("event", "photo", "cursor", "고객/셔츠(가운)", "both");
    const [first, second, desktop] = await Promise.all([
      mobile(), mobile(), fetchPersonSelectImagePage("event", "photo", "cursor", "고객/셔츠(가운)"),
      fetchPersonSelectImagePage("event", "photo", "cursor", "고객/스크럽(가운)", "both"),
      fetchPersonSelectImagePage("event", "photo", null, "고객/셔츠(가운)", "both"),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(first.images[0]).toMatchObject({ thumb_url: "thumb", preview_url: "preview" });
    expect(second).toEqual(first);
    expect(desktop.images[0].preview_url).toBe("");
    const params = new URL(fetchMock.mock.calls[0][0], "https://olivia.test").searchParams;
    expect(Object.fromEntries(params)).toMatchObject({ variant: "both", cursor: "cursor", folder: "고객/셔츠(가운)" });
  });

  it("reuses overlapping in-flight preview requests by image id", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input), "https://olivia.test");
      const imageIds = url.searchParams.getAll("imageId");
      return {
        ok: true,
        json: async () => ({
          images: imageIds.map((id) => ({
            id,
            original_file_name: `${id}.JPG`,
            thumb_url: `thumb-${id}`,
            preview_url: `preview-${id}`,
            width: null,
            height: null,
          })),
        }),
      } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const first = fetchPersonSelectPreviewUrls("event", "profile", ["a", "b"]);
    const second = fetchPersonSelectPreviewUrls("event", "profile", ["b", "c"]);
    const [firstImages, secondImages] = await Promise.all([first, second]);

    expect(firstImages.map((image) => image.id)).toEqual(["a", "b"]);
    expect(secondImages.map((image) => image.id)).toEqual(["b", "c"]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondUrl = new URL(String(fetchMock.mock.calls[1][0]), "https://olivia.test");
    expect(secondUrl.searchParams.getAll("imageId")).toEqual(["c"]);
  });

  it("deduplicates the same preview id inside one request", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        images: [{
          id: "a",
          original_file_name: "a.JPG",
          thumb_url: "thumb-a",
          preview_url: "preview-a",
          width: null,
          height: null,
        }],
      }),
    }) as Response);
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchPersonSelectPreviewUrls("event", "profile", ["a", "a", "a"]);

    expect(result.map((image) => image.id)).toEqual(["a"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
