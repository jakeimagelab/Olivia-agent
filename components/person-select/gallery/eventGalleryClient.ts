import type { GalleryPersonalGroup, GalleryViewer, PersonSelectDeliveryKind, PersonSelectGalleryBrand } from "@/lib/person-select/gallery";

export type GalleryEvent = { title: string; brand_settings: PersonSelectGalleryBrand };
export type GalleryPhoto = {
  id: string;
  fileName: string;
  kind: PersonSelectDeliveryKind;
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
  staffPhotos?: { personal: GalleryPhoto[]; groups: GalleryPersonalGroup[]; unassigned: GalleryPhoto[] };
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
  target: { deliveryId: string } | { scope: "mine" };
  useArchive: boolean;
  signal: AbortSignal;
  onProgress: (message: string) => void;
}) {
  const { apiBase, target, useArchive, signal, onProgress } = input;
  const query = new URLSearchParams(target).toString();
  let files: GalleryDownloadFile[] | undefined;
  if (!useArchive) {
    try {
      ({ files } = await galleryRequest<{ files: GalleryDownloadFile[] }>(`${apiBase}/gallery/download-urls?${query}`, { signal }));
    } catch (error) {
      if (!(error instanceof GalleryRequestError && error.code === "NAS_REQUIRED")) throw error;
    }
  }
  files ??= await prepareDownload(apiBase, query, signal, onProgress);
  if (!files.length) throw new Error("받을 사진이 없습니다.");
  for (const [index, file] of files.entries()) {
    if (index) await wait(180);
    signal.throwIfAborted();
    const link = document.createElement("a");
    link.href = file.url;
    link.download = file.fileName;
    link.rel = "noopener noreferrer";
    document.body.appendChild(link);
    link.click();
    link.remove();
  }
}
