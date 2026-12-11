import { describe, expect, it, vi } from "vitest";
import { loadRemoteBridgeSceneJpgs, loadRemoteBridgeThumbnails } from "@/lib/photo-bridge/remoteThumbnails";
import type { BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";

const dataUrl = "data:image/jpeg;base64,/9j/2Q==";

function thumb(index: number) {
  return {
    relativePath: `IMG_${String(index).padStart(4, "0")}.JPG`,
    name: `IMG_${String(index).padStart(4, "0")}.JPG`,
    size: 1000 + index,
    lastModified: 1_700_000_000_000 + index,
    captureTimestamp: 1_600_000_000_000 + index,
    timestampSource: "datetime_original" as const,
    dataUrl,
  };
}

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

type PageRequest = { remote_path: string; max_count: number; offset: number };

function completedPage(request: PageRequest, total: number) {
  return response({
    ok: true,
    job: {
      action: "PHOTO_THUMBS",
      status: "COMPLETED",
      result: {
        ok: true,
        folder: request.remote_path,
        total,
        thumbs: Array.from(
          { length: Math.min(request.max_count, total - request.offset) },
          (_, index) => thumb(request.offset + index),
        ),
      },
    },
  });
}

describe("remote Bridge thumbnails", () => {
  it("loads thumbnails outside the visible grid before analyzing the whole folder", async () => {
    const images = Array.from({ length: 43 }, (_, index) => thumb(index));
    const jpgs: BridgeJpgFile[] = images.map((image, index) => ({
      ...image, id: image.relativePath, extension: "JPG", relativeDirectory: "",
      thumbnailUrl: index === 0 ? dataUrl : undefined,
    }));
    const requested: string[][] = [];
    vi.stubGlobal("fetch", vi.fn(async (_input: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { payload: { photo_paths: string[] } };
        requested.push(body.payload.photo_paths);
        return response({ job: { id: "job" } });
      }
      const paths = requested.at(-1)!;
      return response({
        job: { action: "PHOTO_THUMBS", status: "COMPLETED",
          result: { ok: true, folder: "shoot/JPG전체", total: paths.length, thumbs: images.filter((image) => paths.includes(image.relativePath)) } },
      });
    }));
    try {
      const progress = vi.fn();
      const result = await loadRemoteBridgeSceneJpgs("shoot/JPG전체", jpgs, new AbortController().signal, progress);
      expect(requested.map((paths) => paths.length)).toEqual([40, 2]);
      expect(requested.flat()).toEqual(jpgs.slice(1).map((photo) => photo.relativePath));
      expect(result.map((photo) => photo.thumbnailUrl)).toEqual(jpgs.map(() => dataUrl));
      expect(progress).toHaveBeenLastCalledWith(43, 43);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("loads more than 400 thumbnails in verified pages", async () => {
    const posts: PageRequest[] = [];
    const progress: Array<{ offset: number; received: number; count: number }> = [];
    const fetcher = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { payload: PageRequest };
        posts.push(body.payload);
        return response({ ok: true, job: { id: `job-${posts.length}` } });
      }
      return completedPage(posts.at(-1)!, 401);
    });

    const result = await loadRemoteBridgeThumbnails("shoot/JPG전체", {
      fetcher: fetcher as typeof fetch,
      pollIntervalMs: 0,
      onPage: (page) => progress.push({
        offset: page.offset,
        received: page.received,
        count: page.thumbs.length,
      }),
    });

    expect(result.total).toBe(401);
    expect(result.thumbs).toHaveLength(401);
    expect(result.thumbs[0].captureTimestamp).toBe(1_600_000_000_000);
    expect(result.thumbs[0].timestampSource).toBe("datetime_original");
    expect(posts).toEqual([0, 100, 200, 300, 400].map((offset) => ({ remote_path: "shoot/JPG전체", max_count: 100, offset })));
    expect(progress).toEqual([
      { offset: 0, received: 100, count: 100 },
      { offset: 100, received: 200, count: 100 },
      { offset: 200, received: 300, count: 100 },
      { offset: 300, received: 400, count: 100 },
      { offset: 400, received: 401, count: 1 },
    ]);
  });

  it.each(["worker report", "HTTP response"])("continues from the same offset after a 413 in the %s", async (source) => {
    const posts: PageRequest[] = [];
    const progress: number[] = [];
    const fetcher = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push((JSON.parse(String(init.body)) as { payload: PageRequest }).payload);
        return response({ ok: true, job: { id: `job-${posts.length}` } });
      }
      const request = posts.at(-1)!;
      if (request.offset === 100 && request.max_count === 100) {
        return source === "HTTP response" ? new Response("FUNCTION_RESPONSE_PAYLOAD_TOO_LARGE", { status: 413 })
          : response({
            job: { action: "PHOTO_THUMBS", status: "FAILED", error: "작업 상태 보고 실패 (413): Request Entity Too Large\nFUNCTION_PAYLOAD_TOO_LARGE" },
          });
      }
      return completedPage(request, 161);
    });

    const result = await loadRemoteBridgeThumbnails("shoot/JPG전체", {
      fetcher: fetcher as typeof fetch,
      onPage: (page) => progress.push(page.received),
    });
    expect(posts.map(({ offset, max_count }) => [offset, max_count])).toEqual([[0, 100], [100, 100], [100, 50], [150, 50]]);
    expect(progress).toEqual([100, 150, 161]);
    expect(result.thumbs.map((item) => item.relativePath)).toEqual(Array.from({ length: 161 }, (_, index) => thumb(index).relativePath));
  });

  it("fails when a completed page stops before the reported total", async () => {
    let created = 0;
    const fetcher = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") {
        created += 1;
        return response({ ok: true, job: { id: `job-${created}` } });
      }
      return response({
        ok: true,
        job: {
          id: `job-${created}`,
          action: "PHOTO_THUMBS",
          status: "COMPLETED",
          result: {
            ok: true,
            folder: "shoot/JPG전체",
            total: 101,
            thumbs: created === 1 ? Array.from({ length: 100 }, (_, index) => thumb(index)) : [],
          },
        },
      });
    });

    await expect(loadRemoteBridgeThumbnails("shoot/JPG전체", {
      fetcher: fetcher as typeof fetch,
      pollIntervalMs: 0,
    })).rejects.toThrow("100/101장만 받았습니다");
  });

  it("rejects thumbnails returned for a different NAS folder", async () => {
    const fetcher = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === "POST") {
        return response({ ok: true, job: { id: "job-wrong-folder" } });
      }
      return response({
        ok: true,
        job: {
          id: "job-wrong-folder",
          action: "PHOTO_THUMBS",
          status: "COMPLETED",
          result: {
            ok: true,
            folder: "another-shoot/JPG전체",
            total: 1,
            thumbs: [thumb(1)],
          },
        },
      });
    });

    await expect(loadRemoteBridgeThumbnails("shoot/JPG전체", {
      fetcher: fetcher as typeof fetch,
      pollIntervalMs: 0,
    })).rejects.toThrow("요청한 폴더와 다른 NAS 썸네일 결과");
  });
});
