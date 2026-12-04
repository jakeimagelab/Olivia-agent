import { normalizeDeliveryFileName } from "@/lib/person-select/deliveries";
import type { GalleryPersonalGroup, GalleryPhotoDisplayKind, GalleryViewer, PersonSelectDeliveryKind, PersonSelectGalleryBrand } from "@/lib/person-select/gallery";

export type GalleryEvent = { title: string; brand_settings: PersonSelectGalleryBrand };
export type GalleryPhoto = {
  id: string;
  fileName: string;
  kind: PersonSelectDeliveryKind;
  displayKind?: GalleryPhotoDisplayKind;
  preview_url: string | null;
  downloadable: boolean;
  isStaffLabel?: boolean;
  coOwnerNames?: string[];
};
type DownloadAccess = { expiresAt: string | null; downloadAvailable: boolean };
export type GalleryResponse = {
  event: GalleryEvent;
  viewer: { displayName: string };
  role: GalleryViewer["role"];
  shared: GalleryPhoto[];
  mine: GalleryPhoto[];
  staffPhotos?: { personal: GalleryPhoto[]; groups: GalleryPersonalGroup[]; unassigned: GalleryPhoto[]; canDownloadAll?: boolean };
  access: DownloadAccess & { group: DownloadAccess };
};

export class GalleryRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

export async function galleryRequest<T>(url: string, options?: RequestInit) {
  const response = await fetch(url, { cache: "no-store", ...options });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.ok) {
    throw new GalleryRequestError(body?.error || "요청을 처리하지 못했습니다. 다시 시도해 주세요.", response.status, body?.code);
  }
  return body as T;
}

type GalleryDownloadFile = { url: string; fileName: string };
export type GalleryReadyDownload = GalleryDownloadFile & { file?: File };

export function isGalleryAppleMobile(userAgent: string, maxTouchPoints: number) {
  return /iPhone|iPad|iPod/iu.test(userAgent) || (/Macintosh/iu.test(userAgent) && maxTouchPoints > 1);
}
const GALLERY_ARCHIVE_CONCURRENCY = 4;

function startDownload(url: string, fileName: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.rel = "noopener noreferrer";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function archiveFileName(fileName: string, usedNames: Set<string>) {
  const base = fileName.normalize("NFC").replace(/[\\/:*?"<>|]/gu, "_").trim().replace(/\.+$/u, "") || "사진.jpg";
  const extension = /\.[^.]+$/u.exec(base)?.[0] ?? "";
  const stem = base.slice(0, base.length - extension.length);
  let name = base;
  let suffix = 2;
  while (usedNames.has(normalizeDeliveryFileName(name))) {
    name = `${stem} (${suffix++})${extension}`;
  }
  usedNames.add(normalizeDeliveryFileName(name));
  return name;
}

async function buildGalleryArchive(
  files: GalleryDownloadFile[],
  title: string,
  signal: AbortSignal,
  onProgress: (message: string) => void,
) {
  if (!files.length) throw new Error("받을 사진이 없습니다.");
  const { Zip, ZipPassThrough } = await import("fflate");
  const chunks: BlobPart[] = [];
  const usedNames = new Set<string>();
  let archiveError: Error | undefined;
  const archive = new Zip((error, chunk) => {
    if (error) archiveError = error;
    else chunks.push(chunk as BlobPart);
  });
  let doneCount = 0;
  onProgress(`원본 받는 중 0/${files.length}장`);
  try {
    for (let offset = 0; offset < files.length; offset += GALLERY_ARCHIVE_CONCURRENCY) {
      signal.throwIfAborted();
      const batch = files.slice(offset, offset + GALLERY_ARCHIVE_CONCURRENCY);
      const results = await Promise.allSettled(batch.map(async (file) => {
        const entry = new ZipPassThrough(archiveFileName(file.fileName, usedNames));
        archive.add(entry);
        const response = await fetch(file.url, { signal });
        if (!response.ok || !response.body) throw new Error(`${file.fileName} 원본을 받지 못했습니다. 다시 시도해 주세요.`);
        const reader = response.body.getReader();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            entry.push(value);
          }
          entry.push(new Uint8Array(), true);
        } finally {
          reader.releaseLock();
        }
        onProgress(`원본 받는 중 ${++doneCount}/${files.length}장`);
      }));
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
      }
      if (archiveError) throw archiveError;
    }
    signal.throwIfAborted();
    archive.end();
    if (archiveError) throw archiveError;
  } catch (error) {
    archive.terminate();
    throw error;
  }
  return new File(chunks, `${title}_행사사진.zip`, { type: "application/zip" });
}

type PrepareJob = {
  id: string;
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED" | "CANCELED";
  progress?: { message?: string } | null;
  downloadUrl?: string;
  fileName?: string;
  error?: string;
};

function wait(milliseconds: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, milliseconds));
}

async function prepareDownload(apiBase: string, query: string, signal: AbortSignal, onProgress: (message: string) => void) {
  const url = `${apiBase}/gallery/download?${query}`;
  const initial = await galleryRequest<{ job: PrepareJob }>(url, { method: "POST", signal });
  const expiration = Date.now() + 4 * 60_000;
  for (;;) {
    signal.throwIfAborted();
    const { job } = await galleryRequest<{ job: PrepareJob }>(`${url}&jobId=${encodeURIComponent(initial.job.id)}`, { signal });
    if (job.status === "COMPLETED" && job.downloadUrl) {
      return [{ url: job.downloadUrl, fileName: job.fileName ?? "행사사진.zip" }];
    }
    if (job.status === "FAILED" || job.status === "CANCELED") {
      throw new Error(job.error || "원본 준비를 마치지 못했습니다. 다시 시도해 주세요.");
    }
    if (Date.now() >= expiration) throw new Error("원본을 준비하고 있습니다. 잠시 뒤 다시 눌러 주세요.");
    onProgress(job.progress?.message || "원본을 다운로드할 수 있게 준비하고 있어요.");
    await wait(4_000);
  }
}

export async function downloadGalleryFiles(input: {
  apiBase: string;
  target: { deliveryId: string } | { scope: "mine" | "staff" };
  useArchive: boolean;
  downloadWatermark?: boolean;
  title: string;
  signal: AbortSignal;
  onProgress: (message: string) => void;
  onReady?: (download: GalleryReadyDownload) => void;
}) {
  const { apiBase, target, useArchive, downloadWatermark, title, signal, onProgress, onReady } = input;
  const query = new URLSearchParams(target).toString();
  let files: GalleryDownloadFile[] | undefined;
  if (!useArchive || downloadWatermark) {
    try {
      ({ files } = await galleryRequest<{ files: GalleryDownloadFile[] }>(`${apiBase}/gallery/download-urls?${query}`, { signal }));
    } catch (error) {
      if (!(error instanceof GalleryRequestError && error.code === "NAS_REQUIRED")) throw error;
    }
  }
  if (files && "scope" in target && (target.scope === "staff" || (downloadWatermark && useArchive) || (onReady && files.length > 1))) {
    const file = await buildGalleryArchive(files, title, signal, onProgress);
    signal.throwIfAborted();
    const url = URL.createObjectURL(file);
    if (onReady) {
      onReady({ url, fileName: file.name, file });
    } else {
      try {
        startDownload(url, file.name);
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 2_000);
      }
    }
    return;
  }
  files ??= await prepareDownload(apiBase, query, signal, onProgress);
  if (!files.length) throw new Error("받을 사진이 없습니다.");
  if (onReady) {
    const [download] = files;
    signal.throwIfAborted();
    if (!/\.jpe?g$/iu.test(download.fileName)) {
      onReady(download);
      return;
    }
    onProgress("저장할 사진을 받는 중이에요.");
    const response = await fetch(download.url, { cache: "no-store", signal });
    if (!response.ok) throw new GalleryRequestError("사진을 받지 못했습니다. 다시 시도해 주세요.", response.status);
    const image = await response.blob();
    const header = new Uint8Array(await image.slice(0, 3).arrayBuffer());
    signal.throwIfAborted();
    if (header[0] !== 0xff || header[1] !== 0xd8 || header[2] !== 0xff) {
      throw new Error("JPG 사진을 받지 못했습니다. 다시 시도해 주세요.");
    }
    const file = new File([image], download.fileName, { type: "image/jpeg" });
    onReady({ url: URL.createObjectURL(file), fileName: file.name, file });
    return;
  }
  for (const [index, file] of files.entries()) {
    if (index) await wait(180);
    signal.throwIfAborted();
    startDownload(file.url, file.fileName);
  }
}
