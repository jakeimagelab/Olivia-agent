"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PersonSelectImageData } from "./usePersonChoiceSync";
import {
  clearPersonSelectImageRequestCache,
  fetchPersonSelectImagePage,
  fetchPersonSelectPreviewUrls,
  type PersonSelectImagePage,
  type PersonSelectPageVariant,
} from "./personSelectImageRequests";
import {
  clearPersonSelectImageCacheEntries,
  personSelectImageCacheKey,
  readPersonSelectImageCache,
  writePersonSelectImageCache,
} from "./personSelectImageCache";
import {
  mergePersonSelectImagePages,
  mergePersonSelectSeedImages,
  mergePersonSelectPreviewUrls,
} from "./personSelectImageState";

export {
  isPersonSelectImagePageNearEnd,
  mergePersonSelectImagePages,
  mergePersonSelectPreviewUrls,
} from "./personSelectImageState";

export function clearPersonSelectImageCache(slug: string) {
  clearPersonSelectImageCacheEntries(slug);
  clearPersonSelectImageRequestCache(slug);
}

export function usePersonSelectImages(
  slug: string,
  category: string,
  seedImages: readonly PersonSelectImageData[] = [],
  variant: PersonSelectPageVariant = "thumbnail",
) {
  const [location, setLocation] = useState<{ category: string; path: string | null | undefined }>({ category, path: null });
  const path = location.category === category ? location.path : null;
  const cacheKey = JSON.stringify([category, variant, path === undefined ? false : path]);
  const initialCache = readPersonSelectImageCache(slug, cacheKey);
  const [tree, setTree] = useState(() => ({ category, manifest: initialCache?.manifest, home: initialCache?.home }));
  const [known, setKnown] = useState<{ category: string; images: PersonSelectImageData[] }>({ category, images: [] });
  const openFolder = useCallback((next: string | undefined) => {
    setLocation({ category, path: next });
  }, [category]);
  const [images, setImages] = useState<PersonSelectImageData[]>(() => initialCache?.images ?? []);
  const [loading, setLoading] = useState(() => !initialCache);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(initialCache?.nextCursor ?? null);
  const [pageError, setPageError] = useState("");
  const imagesRef = useRef(images);

  const nextCursorRef = useRef(nextCursor);
  const loadMoreRef = useRef<Promise<boolean> | null>(null);
  const scopeRef = useRef(personSelectImageCacheKey(slug, cacheKey));

  scopeRef.current = personSelectImageCacheKey(slug, cacheKey);

  useEffect(() => { imagesRef.current = images; }, [images]);
  const installPage = useCallback((page: PersonSelectImagePage, reset: boolean) => {
    if (page.manifest) setTree({ category, manifest: page.manifest, home: page.home });
    const base = reset ? [] : imagesRef.current;
    const merged = mergePersonSelectImagePages(base, page.images);
    imagesRef.current = merged;
    nextCursorRef.current = page.nextCursor;
    const cached = reset ? null : readPersonSelectImageCache(slug, cacheKey);
    writePersonSelectImageCache(slug, cacheKey, {
      ...cached,
      ...(page.manifest ? { manifest: page.manifest, home: page.home } : {}),
      images: merged,
      fetchedAt: cached?.fetchedAt ?? Date.now(),
      nextCursor: page.nextCursor,
    });
    setImages(merged);
    setNextCursor(page.nextCursor);
    setPageError("");
  }, [cacheKey, category, slug]);

  useEffect(() => {
    let active = true;
    loadMoreRef.current = null;
    setLoadingMore(false);
    const entry = readPersonSelectImageCache(slug, cacheKey);
    const seeded = entry?.images ?? [];
    if (entry?.manifest) setTree({ category, manifest: entry.manifest, home: entry.home });
    imagesRef.current = seeded;
    nextCursorRef.current = entry?.nextCursor ?? null;
    setImages(seeded);
    setNextCursor(entry?.nextCursor ?? null);
    setPageError("");
    if (entry) {
      setLoading(false);
      return () => { active = false; };
    }
    setLoading(true);
    void fetchPersonSelectImagePage(slug, category, null, path, variant)
      .then((page) => {
        if (!active) return;
        installPage(page, true);
      })
      .catch((cause) => {
        if (!active || imagesRef.current.length) return;
        const fallback: PersonSelectImageData[] = [];
        imagesRef.current = fallback;
        setImages(fallback);
        setPageError(cause instanceof Error ? cause.message : "사진을 불러오지 못했어요.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [cacheKey, category, installPage, path, slug, variant]);

  const allImages = useMemo(() => mergePersonSelectSeedImages(mergePersonSelectImagePages(
    known.category === category ? known.images : [], images,
  ), seedImages), [category, images, known, seedImages]);
  const navigate = useCallback((next: string | undefined) => {
    setKnown({ category, images: allImages });
    openFolder(next);
  }, [allImages, category, openFolder]);

  const loadMore = useCallback(() => {
    const cursor = nextCursorRef.current;
    if (!cursor) return Promise.resolve(false);
    if (loadMoreRef.current) return loadMoreRef.current;
    const scopeKey = personSelectImageCacheKey(slug, cacheKey);
    setLoadingMore(true);
    setPageError("");
    const request = fetchPersonSelectImagePage(slug, category, cursor, path, variant)
      .then((page) => {
        if (scopeRef.current !== scopeKey) return false;
        installPage(page.nextCursor === cursor ? { ...page, nextCursor: null } : page, false);
        return true;
      })
      .catch((cause) => {
        if (scopeRef.current !== scopeKey) return false;
        setPageError(cause instanceof Error ? cause.message : "다음 사진을 불러오지 못했어요.");
        return false;
      })
      .finally(() => {
        if (loadMoreRef.current !== request) return;
        loadMoreRef.current = null;
        if (scopeRef.current === scopeKey) setLoadingMore(false);
      });
    loadMoreRef.current = request;
    return request;
  }, [cacheKey, category, installPage, path, slug, variant]);

  const allById = useMemo(() => new Map(allImages.map((image) => [image.id, image])), [allImages]);
  const ensurePreviews = useCallback(async (imageIds: string[], refresh = false) => {
    const missing = imageIds.filter((id) => {
      const image = allById.get(id);
      return image && (refresh || !image.preview_url);
    });
    if (!missing.length) return;
    // Unavailable previews leave the thumbnail in place. Do not trigger a render/retry loop.
    const previews = await fetchPersonSelectPreviewUrls(slug, category, missing).catch(() => []);
    if (!previews.length || scopeRef.current !== personSelectImageCacheKey(slug, cacheKey)) return;
    const merged = mergePersonSelectPreviewUrls(imagesRef.current, previews);
    if (merged !== imagesRef.current) {
      imagesRef.current = merged;
      const cached = readPersonSelectImageCache(slug, cacheKey);
      if (cached) writePersonSelectImageCache(slug, cacheKey, { ...cached, images: merged });
      setImages(merged);
    }
    setKnown((current) => {
      const source = mergePersonSelectSeedImages(current.images, seedImages);
      const updated = mergePersonSelectPreviewUrls(source, previews);
      return updated === source ? current : { category, images: updated };
    });
    if (variant === "thumbnail") {
      for (const preview of previews) if (preview.preview_url) new Image().src = preview.preview_url;
    }
  }, [allById, cacheKey, category, seedImages, slug, variant]);
  const manifest = tree.category === category ? tree.manifest : undefined;
  const current = path === null ? tree.home ?? "" : path;
  return {
    folders: manifest?.folders.length ? { manifest, current, onOpen: navigate } : null,
    allImages,
    images,
    loading,
    loadingMore,
    pageError,
    hasMore: Boolean(nextCursor),
    loadMore,
    ensurePreviews,
  };
}
