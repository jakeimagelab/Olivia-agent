"use client";

import { useEffect, useState } from "react";
import { readApiResponse } from "@/lib/http/apiResponse";
import { kioskMediaUrl, type KioskPhoto, type KioskProject } from "@/lib/photo-share/kiosk/types";
import KioskFinale from "./KioskFinale";
import css from "./KioskScreen.module.css";

const PHOTO_LIMIT = 104;
const PRELOAD_CONCURRENCY = 12;
const LIST_TIMEOUT_MS = 3_000;
const IMAGE_TIMEOUT_MS = 12_000;
const metanetWordmarks = {
  white: "/kiosk/metanet-finale-wordmark-white.png",
  navy: "/kiosk/metanet-finale-wordmark-navy.png",
  slogan: "Smart Pivot 2027",
};

export type FinaleSource = Pick<KioskProject,
  "event_name" | "grid_slogan" | "logo_asset_id" | "grid_background_asset_id" | "grid_landscape_background_asset_id"
> & { photos: readonly KioskPhoto[] };

type FinaleMedia = {
  title: string;
  slogan: string;
  logoUrl?: string;
  lightLogoUrl?: string;
  backgroundUrl?: string;
  photos: { url: string; group: boolean }[];
};

async function latestSource(api: string, fallback: FinaleSource, signal: AbortSignal): Promise<FinaleSource> {
  const request = new AbortController();
  const abort = () => request.abort();
  const timeout = setTimeout(abort, LIST_TIMEOUT_MS);
  signal.addEventListener("abort", abort, { once: true });
  try {
    const response = await fetch(api, { cache: "no-store", signal: request.signal });
    const data = await readApiResponse<Partial<FinaleSource>>(response, "피날레 사진");
    return { ...fallback, ...data };
  } catch {
    return fallback;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}

function preloadImage(url: string | undefined, signal: AbortSignal): Promise<HTMLImageElement | undefined> {
  if (!url || signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const image = new Image();
    function finish(result?: HTMLImageElement) {
      image.onload = image.onerror = null;
      signal.removeEventListener("abort", abort);
      resolve(result);
    }
    function abort() {
      finish();
      image.removeAttribute("src");
    }
    image.onload = () => {
      if (image.decode) void image.decode().then(() => finish(image), () => finish());
      else finish(image);
    };
    image.onerror = () => finish();
    signal.addEventListener("abort", abort, { once: true });
    image.src = url;
  });
}

async function prepareFinale(slug: string, source: FinaleSource, signal: AbortSignal): Promise<FinaleMedia> {
  const preload = new AbortController();
  const abort = () => preload.abort();
  const timeout = setTimeout(abort, IMAGE_TIMEOUT_MS);
  signal.addEventListener("abort", abort, { once: true });

  const selected = source.photos.slice(0, PHOTO_LIMIT);
  const photos = new Array<FinaleMedia["photos"][number] | undefined>(selected.length).fill(undefined);
  let next = 0;
  async function loadPhotos() {
    while (!preload.signal.aborted && next < selected.length) {
      const index = next++;
      const photo = selected[index];
      const url = photo.image_url ?? kioskMediaUrl(slug, photo.id, photo.asset_id, true);
      const image = await preloadImage(url, preload.signal);
      if (!image) continue;
      const group = photo.grid_span == null ? image.naturalWidth > image.naturalHeight : photo.grid_span === 2;
      photos[index] = { url, group };
    }
  }
  function loadAsset(key: string, id?: string | null) {
    return preloadImage(id ? kioskMediaUrl(slug, key, id) : undefined, preload.signal);
  }

  try {
    const wordmarks = slug === "mtn2026" ? metanetWordmarks : undefined;
    const [logo, lightLogo, landscape, portrait] = await Promise.all([
      wordmarks ? preloadImage(wordmarks.white, preload.signal) : loadAsset("logo", source.logo_asset_id),
      preloadImage(wordmarks?.navy, preload.signal),
      loadAsset("landscape-background", source.grid_landscape_background_asset_id),
      loadAsset("background", source.grid_background_asset_id),
      ...Array.from({ length: Math.min(PRELOAD_CONCURRENCY, photos.length) }, loadPhotos),
    ]);
    return {
      title: source.event_name,
      slogan: source.grid_slogan || wordmarks?.slogan || "",
      logoUrl: logo?.src,
      lightLogoUrl: lightLogo?.src,
      backgroundUrl: (landscape ?? portrait)?.src,
      photos: photos.filter((photo) => photo !== undefined),
    };
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}

export default function KioskFinalePlayback({ api, slug, source }: { api: string; slug: string; source: FinaleSource }) {
  const [initialSource] = useState(source);
  const [media, setMedia] = useState<FinaleMedia | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    async function prepare() {
      const latest = await latestSource(api, initialSource, controller.signal);
      if (controller.signal.aborted) return;
      const ready = await prepareFinale(slug, latest, controller.signal);
      if (!controller.signal.aborted) setMedia(ready);
    }
    void prepare();
    return () => controller.abort();
  }, [api, slug, initialSource]);

  return media ? <KioskFinale {...media} /> : <div className={css.finaleLoading} role="status">피날레 준비 중…</div>;
}
