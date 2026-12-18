"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PersonSelectImageData } from "./usePersonChoiceSync";
import {
  clearPersonSelectImageRequestCache,
  fetchPersonSelectImagePage,
  fetchPersonSelectPreviewUrls,
  type PersonSelectImagePage,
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
) {
  const [location, setLocation] = useState<{ category: string; path: string | null | undefined }>({ category, path: null });
  const path = location.category === category ? location.path : null;
  const cacheKey = JSON.stringify([category, path === undefined ? false : path]);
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

  const imageByIdRef = useRef(new Map(images.map((image) => [image.id, image])));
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
    imageByIdRef.current = new Map(merged.map((image) => [image.id, image]));
    nextCursorRef.current = page.nextCursor;
    writePersonSelectImageCache(slug, cacheKey, {
      ...readPersonSelectImageCache(slug, cacheKey),
      ...(page.manifest ? { manifest: page.manifest, home: page.home } : {}),
      images: merged,
      fetchedAt: Date.now(),
      nextCursor: page.nextCursor,
    });
    setImages(merged);
    setNextCursor(page.nextCursor);
    setPageError("");
  }, [cacheKey, category, path, slug]);

  useEffect(() => {
    let active = true;
    loadMoreRef.current = null;
    setLoadingMore(false);
    const entry = readPersonSelectImageCache(slug, cacheKey);
    const seeded = entry?.images ?? [];
    if (entry?.manifest) setTree({ category, manifest: entry.manifest, home: entry.home });
    imagesRef.current = seeded;
    imageByIdRef.current = new Map(seeded.map((image) => [image.id, image]));
    nextCursorRef.current = entry?.nextCursor ?? null;
    setImages(seeded);
    setNextCursor(entry?.nextCursor ?? null);
    setPageError("");
    if (entry) {
      setLoading(false);
      return () => { active = false; };
    }
    setLoading(true);
    void fetchPersonSelectImagePage(slug, category, null, path)
      .then((page) => {
        if (!active) return;
        installPage(page, true);
      })
      .catch((cause) => {
        if (!active || imagesRef.current.length) return;
        const fallback: PersonSelectImageData[] = [];
        imagesRef.current = fallback;
        imageByIdRef.current = new Map(fallback.map((image) => [image.id, image]));
        setImages(fallback);
        setPageError(cause instanceof Error ? cause.message : "사진을 불러오지 못했어요.");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [cacheKey, category, installPage, path, slug]);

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
    const request = fetchPersonSelectImagePage(slug, category, cursor, path)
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
  }, [cacheKey, category, installPage, path, slug]);

  const ensurePreviews = useCallback(async (imageIds: readonly string[]) => {
    const missingIds = imageIds.filter((imageId) => {
      const image = imageByIdRef.current.get(imageId) ?? allImages.find((entry) => entry.id === imageId);
      return image && !image.preview_url;
    });
    if (!missingIds.length) return;
    const previews = await fetchPersonSelectPreviewUrls(slug, category, missingIds);
    if (scopeRef.current !== personSelectImageCacheKey(slug, cacheKey)) return;
    setKnown((current) => ({ ...current, images: mergePersonSelectPreviewUrls(current.images, previews) }));
    setImages((current) => {
      const merged = mergePersonSelectPreviewUrls(current, previews);
      imagesRef.current = merged;
      imageByIdRef.current = new Map(merged.map((image) => [image.id, image]));
      writePersonSelectImageCache(slug, cacheKey, {
      ...readPersonSelectImageCache(slug, cacheKey),
        images: merged,
        fetchedAt: Date.now(),
        nextCursor: nextCursorRef.current,
      });
      return merged;
    });
    for (const preview of previews) if (preview.preview_url) new Image().src = preview.preview_url;
  }, [allImages, cacheKey, slug, category]);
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
