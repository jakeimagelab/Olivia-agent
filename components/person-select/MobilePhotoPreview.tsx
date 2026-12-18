"use client";

import { useEffect, useRef, useState } from "react";
import type { PersonSelectImageData } from "./usePersonChoiceSync";

type PreviewProps = {
  images: readonly PersonSelectImageData[];
  index: number;
  ensurePreviews: (ids: string[], refresh?: boolean) => Promise<void>;
};

// Keep only a small window of decoded images alive. The grid never requests full previews.
export function MobilePhotoPreview({ images, index, ensurePreviews }: PreviewProps) {
  const current = images[index];
  const [readyUrl, setReadyUrl] = useState("");
  const nearby = useRef(new Map<string, HTMLImageElement>());
  const previousIndex = useRef(index);
  const retried = useRef("");

  useEffect(() => {
    let active = true;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    const limited = connection?.saveData || connection?.effectiveType?.includes("2g");
    const direction = index < previousIndex.current ? -1 : 1;
    previousIndex.current = index;
    const offsets = limited ? [0] : [0, direction, 2 * direction, 3 * direction, -direction];
    const windowImages = offsets.map((offset) => images[index + offset]).filter(Boolean);
    const missing = windowImages.filter((item) => !item.preview_url);
    if (missing.length) void ensurePreviews(missing.map((item) => item.id));

    const next = new Map<string, HTMLImageElement>();
    function prepare(url: string, priority: "low" | "high") {
      const image = nearby.current.get(url) ?? new Image();
      image.decoding = "async";
      image.fetchPriority = priority;
      if (!image.src) image.src = url;
      next.set(url, image);
      return image;
    }

    for (const item of windowImages) {
      const visible = item.id === current.id;
      if (!visible && item.thumb_url) prepare(item.thumb_url, "low");
      if (!item.preview_url) continue;
      const image = prepare(item.preview_url, visible ? "high" : "low");
      if (!visible) continue;
      const show = () => { if (active && image.naturalWidth) setReadyUrl(item.preview_url); };
      const recover = () => {
        if (!active || retried.current === item.id) return;
        retried.current = item.id;
        void ensurePreviews([item.id], true);
      };
      if (typeof image.decode === "function") void image.decode().then(show, recover);
      else if (image.complete) { if (image.naturalWidth) show(); else recover(); }
      else {
        image.addEventListener("load", show, { once: true });
        image.addEventListener("error", recover, { once: true });
      }
    }
    // Release obsolete requests when the customer skips ahead faster than the connection.
    for (const [url, image] of nearby.current) {
      if (!next.has(url) && !image.complete) image.removeAttribute("src");
    }
    nearby.current = next;
    return () => { active = false; };
  }, [current.id, ensurePreviews, images, index]);

  return <img key={current.id} src={readyUrl && readyUrl === current.preview_url ? readyUrl : current.thumb_url || current.preview_url}
    alt={current.original_file_name} decoding="async" fetchPriority="high" draggable={false}
    onContextMenu={(event) => event.preventDefault()} />;
}
