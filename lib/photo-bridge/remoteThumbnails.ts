import { normalizeRemoteNasRelativePath } from "@/lib/remote-nas/path";
import type { BridgeJpgFile } from "./bridgeFiles";

const INITIAL_PAGE_SIZE = 100;
const VISIBLE_PAGE_SIZE = 40;
const POLL_INTERVAL_MS = 1_000;
const TIMEOUT_MS = 5 * 60_000;

type JsonRecord = Record<string, unknown>;

class RemoteThumbnailPageTooLargeError extends Error {
  constructor() {
    super("원격 썸네일이 전송 용량 한도를 초과했습니다.");
  }
}

export type RemoteBridgeThumbnail = {
  relativePath: string;
  name: string;
  size: number;
  lastModified: number;
  captureTimestamp?: number;
  timestampSource?: "datetime_original" | "create_date" | "ifd_datetime" | "mtime";
  dataUrl: string;
};

export type RemoteBridgeThumbnailResult = {
  folder: string;
  thumbs: RemoteBridgeThumbnail[];
  total: number;
};

export type RemoteBridgeThumbnailPage = RemoteBridgeThumbnailResult & {
  offset: number;
  received: number;
};

export type RemoteThumbnailOptions = {
  bridgeMode?: "manifest" | "capture";
  fetcher?: typeof fetch;
  signal?: AbortSignal;
  pollIntervalMs?: number;
  timeoutMs?: number;
  onPage?: (page: RemoteBridgeThumbnailPage) => void;
};

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function message(value: unknown, fallback: string) {
  return isRecord(value) && typeof value.error === "string" && value.error.trim()
    ? value.error.trim()
    : fallback;
}

async function readJson(response: Response): Promise<unknown> {
  return response.json().catch(() => ({}));
}

function jobFromBody(value: unknown): JsonRecord {
  if (!isRecord(value) || !isRecord(value.job)) throw new Error("원격 썸네일 작업 정보를 읽지 못했습니다.");
  return value.job;
}

function parseThumb(value: unknown, requiresImage = true): RemoteBridgeThumbnail {
  if (!isRecord(value)) throw new Error("원격 썸네일 항목이 올바르지 않습니다.");
  const relativePath = typeof value.relativePath === "string" ? value.relativePath : "";
  const name = typeof value.name === "string" ? value.name : "";
  const size = typeof value.size === "number" ? value.size : Number.NaN;
  const lastModified = typeof value.lastModified === "number" ? value.lastModified : Number.NaN;
  const captureTimestamp = typeof value.captureTimestamp === "number" && Number.isFinite(value.captureTimestamp)
    ? value.captureTimestamp
    : undefined;
  const timestampSource = value.timestampSource === "datetime_original"
    || value.timestampSource === "create_date"
    || value.timestampSource === "ifd_datetime"
    || value.timestampSource === "mtime"
    ? value.timestampSource
    : undefined;
  const dataUrl = typeof value.dataUrl === "string" ? value.dataUrl : "";
  if (!relativePath || !name || !Number.isFinite(size) || size < 0 || !Number.isFinite(lastModified) || (requiresImage && !dataUrl.startsWith("data:image/jpeg;base64,"))) {
    throw new Error("원격 썸네일 항목이 올바르지 않습니다.");
  }
  return { relativePath, name, size, lastModified, captureTimestamp, timestampSource, dataUrl };
}

function abortError() {
  return new DOMException("작업이 취소되었습니다.", "AbortError");
}

async function wait(ms: number, signal?: AbortSignal) {
  if (signal?.aborted) throw abortError();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchPage(
  remotePath: string,
  offset: number,
  pageSize: number,
  options: Required<Pick<RemoteThumbnailOptions, "fetcher" | "pollIntervalMs" | "timeoutMs">> & Pick<RemoteThumbnailOptions, "signal">,
  mode?: "manifest" | "capture" | "visible",
  paths?: readonly string[],
) {
  if (options.signal?.aborted) throw abortError();
  const createdResponse = await options.fetcher("/api/remote-jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "PHOTO_THUMBS",
      payload: {
        remote_path: remotePath, max_count: pageSize, offset,
        ...(mode ? { bridge_mode: mode } : {}),
        ...(paths ? { photo_paths: paths } : {}),
      },
    }),
    signal: options.signal,
  });
  const createdBody = await readJson(createdResponse);
  if (!createdResponse.ok) throw new Error(message(createdBody, "원격 썸네일 작업을 만들지 못했습니다."));
  const createdJob = jobFromBody(createdBody);
  const jobId = typeof createdJob.id === "string" ? createdJob.id : "";
  if (!jobId) throw new Error("원격 썸네일 작업 ID가 없습니다.");

  const startedAt = Date.now();
  while (Date.now() - startedAt < options.timeoutMs) {
    if (options.signal?.aborted) throw abortError();
    const response = await options.fetcher(`/api/remote-jobs?id=${encodeURIComponent(jobId)}`, {
      method: "GET",
      cache: "no-store",
      signal: options.signal,
    });
    if (response.status === 413) throw new RemoteThumbnailPageTooLargeError();
    const body = await readJson(response);
    if (!response.ok) throw new Error(message(body, "원격 썸네일 상태를 확인하지 못했습니다."));
    const job = jobFromBody(body);
    if (job.action !== "PHOTO_THUMBS") throw new Error("다른 원격 작업 결과가 반환되었습니다.");
    if (job.status === "FAILED" || job.status === "CANCELED") {
      const failure = typeof job.error === "string" ? job.error : typeof job.message === "string" ? job.message : "원격 썸네일 작업에 실패했습니다.";
      if (job.status === "FAILED" && /FUNCTION_(?:RESPONSE_)?PAYLOAD_TOO_LARGE|작업 상태 보고 실패 \(413\)|Request Entity Too Large/iu.test(failure)) {
        throw new RemoteThumbnailPageTooLargeError();
      }
      throw new Error(failure);
    }
    if (job.status === "COMPLETED") {
      if (!isRecord(job.result) || job.result.ok !== true || !Array.isArray(job.result.thumbs)) {
        throw new Error("원격 썸네일 결과를 읽지 못했습니다.");
      }
      const total = typeof job.result.total === "number" ? job.result.total : Number.NaN;
      const folder = typeof job.result.folder === "string" ? job.result.folder : "";
      if (!Number.isInteger(total) || total < 0 || !folder) throw new Error("원격 썸네일 전체 장수가 올바르지 않습니다.");
      const requiresImage = mode === undefined || mode === "visible";
      return { folder, total, thumbs: job.result.thumbs.map((item) => parseThumb(item, requiresImage)) };
    }
    await wait(options.pollIntervalMs, options.signal);
  }
  throw new Error("원격 썸네일을 불러오는 시간이 초과되었습니다.");
}

export async function loadRemoteBridgeThumbnails(
  remotePath: string,
  options: RemoteThumbnailOptions = {},
): Promise<RemoteBridgeThumbnailResult> {
  const path = normalizeRemoteNasRelativePath(remotePath);
  if (!path) throw new Error("NAS 촬영 폴더를 선택해 주세요.");
  const resolved = {
    fetcher: options.fetcher ?? globalThis.fetch.bind(globalThis),
    pollIntervalMs: options.pollIntervalMs ?? POLL_INTERVAL_MS,
    timeoutMs: options.timeoutMs ?? TIMEOUT_MS,
    signal: options.signal,
  };
  const thumbs: RemoteBridgeThumbnail[] = [];
  const seenPaths = new Set<string>();
  let pageSize = options.bridgeMode ? 400 : INITIAL_PAGE_SIZE;
  let total: number | null = null;
  let folder = path;

  while (total === null || thumbs.length < total) {
    const offset = thumbs.length;
    let page: RemoteBridgeThumbnailResult;
    try {
      page = await fetchPage(path, offset, pageSize, resolved, options.bridgeMode);
    } catch (error) {
      if (!(error instanceof RemoteThumbnailPageTooLargeError) || pageSize === 1) throw error;
      pageSize = Math.floor(pageSize / 2);
      continue;
    }
    const pageFolder = normalizeRemoteNasRelativePath(page.folder);
    if (pageFolder !== path) {
      throw new Error("요청한 폴더와 다른 NAS 썸네일 결과가 반환되었습니다. 폴더를 다시 선택해 주세요.");
    }
    if (total !== null && page.total !== total) throw new Error("원격 썸네일 전체 장수가 조회 중 달라졌습니다. 폴더를 다시 선택해 주세요.");
    total = page.total;
    folder = pageFolder;
    if (page.thumbs.length > pageSize) throw new Error(`원격 썸네일 묶음이 요청한 ${pageSize}장을 초과했습니다.`);
    if (page.thumbs.length === 0 && thumbs.length < total) throw new Error(`원격 썸네일이 중간에 끊겼습니다. ${thumbs.length}/${total}장만 받았습니다.`);
    for (const thumb of page.thumbs) {
      if (seenPaths.has(thumb.relativePath)) throw new Error("원격 썸네일에 중복 파일이 있습니다. 폴더를 다시 선택해 주세요.");
      seenPaths.add(thumb.relativePath);
    }
    thumbs.push(...page.thumbs);
    options.onPage?.({
      folder,
      thumbs: page.thumbs,
      total,
      offset,
      received: thumbs.length,
    });
  }

  if (thumbs.length !== total) throw new Error(`원격 썸네일 장수가 맞지 않습니다. ${thumbs.length}/${total}장입니다.`);
  return { folder, thumbs, total };
}


export async function loadRemoteBridgeVisibleThumbnails(
  remotePath: string, paths: readonly string[], signal?: AbortSignal,
) {
  const path = normalizeRemoteNasRelativePath(remotePath);
  if (!path || !paths.length) return [];
  const batch = [...new Set(paths)].slice(0, VISIBLE_PAGE_SIZE);
  const page = await fetchPage(path, 0, batch.length, {
    fetcher: globalThis.fetch.bind(globalThis), pollIntervalMs: 650, timeoutMs: TIMEOUT_MS, signal,
  }, "visible", batch);
  if (normalizeRemoteNasRelativePath(page.folder) !== path) throw new Error("요청한 NAS 폴더와 썸네일 경로가 다릅니다.");
  const requested = new Set(batch);
  return page.thumbs.filter((image) => requested.has(image.relativePath));
}

export async function loadRemoteBridgeSceneJpgs(
  remotePath: string,
  jpgs: readonly BridgeJpgFile[],
  signal: AbortSignal,
  onProgress: (completed: number, total: number) => void,
) {
  const missing = jpgs.filter((photo) => !photo.thumbnailUrl);
  if (!missing.length) return jpgs;
  const urls = new Map<string, string>();
  const loaded = jpgs.length - missing.length;
  onProgress(loaded, jpgs.length);
  for (let offset = 0; offset < missing.length; offset += VISIBLE_PAGE_SIZE) {
    const paths = missing.slice(offset, offset + VISIBLE_PAGE_SIZE).map((photo) => photo.relativePath);
    const thumbs = await loadRemoteBridgeVisibleThumbnails(remotePath, paths, signal);
    for (const thumb of thumbs) urls.set(thumb.relativePath, thumb.dataUrl);
    const unavailable = paths.find((path) => !urls.has(path));
    if (unavailable) throw new Error("NAS에서 “" + unavailable + "”의 썸네일을 불러오지 못했습니다. 연결을 확인하고 다시 시도해 주세요.");
    onProgress(loaded + urls.size, jpgs.length);
  }
  return jpgs.map((photo) => {
    const thumbnailUrl = urls.get(photo.relativePath);
    return thumbnailUrl ? { ...photo, thumbnailUrl } : photo;
  });
}
