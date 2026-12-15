"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import css from "./KioskFinale.module.css";

const STAGE_WIDTH = 1920;
const STAGE_HEIGHT = 1080;
const ROWS = 8;
const COLUMNS = 16;

const slots = Array.from({ length: ROWS * COLUMNS }, (_, index) => {
  const row = Math.floor(index / COLUMNS) + 1;
  const column = index % COLUMNS + 1;
  const distance = Math.hypot(column - 8.5, (row - 4.5) * 1.1) + ((row * 7 + column * 13) % 10) / 25;
  return { row, column, distance, index };
}).filter(({ row, column }) => row < 3 || row > 6 || column < 6 || column > 11)
  .sort((left, right) => left.distance - right.distance);

export type KioskFinalePhoto = { url: string; group: boolean };

async function lightWordmark(source: string): Promise<Blob | null> {
  const logo = new Image();
  logo.src = source;
  await logo.decode();

  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1120 / logo.naturalWidth);
  canvas.width = Math.max(1, Math.round(logo.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(logo.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.drawImage(logo, 0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const rgba = pixels.data;
  if (!rgba.some((alpha, index) => index % 4 === 3 && alpha < 255)) return null;
  for (let index = 0; index < rgba.length; index += 4) {
    if (!rgba[index + 3]) continue;
    const min = Math.min(rgba[index], rgba[index + 1], rgba[index + 2]);
    const max = Math.max(rgba[index], rgba[index + 1], rgba[index + 2]);
    // Preserve the coloured symbol and the transparent edge of the wordmark.
    if (min >= 120 && max - min <= 36) {
      rgba[index] = 27;
      rgba[index + 1] = 36;
      rgba[index + 2] = 84;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

function useLightWordmark(logoUrl?: string) {
  const [converted, setConverted] = useState<{ source: string; url: string }>();
  useEffect(() => {
    if (!logoUrl) return;
    let disposed = false;
    let objectUrl: string | undefined;
    void lightWordmark(logoUrl).then((blob) => {
      if (disposed || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setConverted({ source: logoUrl, url: objectUrl });
    }).catch(() => {
      // If the browser cannot read the image pixels, keep the uploaded mark.
    });
    return () => {
      disposed = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [logoUrl]);
  return converted?.source === logoUrl ? converted?.url : logoUrl;
}

export default function KioskFinale({ title, slogan, backgroundUrl, logoUrl, closingMessage, photos }: {
  title: string;
  slogan: string;
  backgroundUrl?: string;
  logoUrl?: string;
  closingMessage?: readonly [string, string];
  photos: readonly KioskFinalePhoto[];
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const wordmark = useLightWordmark(closingMessage ? undefined : logoUrl);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const stage = stageRef.current;
    if (!viewport || !stage) return;
    const fit = () => {
      const scale = Math.min(viewport.clientWidth / STAGE_WIDTH, viewport.clientHeight / STAGE_HEIGHT);
      stage.style.setProperty("--stage-scale", String(scale));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  const photoCount = Math.min(photos.length, slots.length);

  return (
    <div className={css.viewport} ref={viewportRef} data-kiosk-finale role="region" aria-label="행사 피날레"
      onContextMenu={(event) => event.preventDefault()}>
      <div className={css.stage} ref={stageRef} data-finale-stage>
        <div className={css.background} aria-hidden="true"
          style={backgroundUrl ? { backgroundImage: "url(" + JSON.stringify(backgroundUrl) + ")" } : undefined} />
        <div className={css.grid} aria-hidden="true">
          <div className={css.center}>
            {logoUrl && (
              /* The kiosk media endpoint already serves a sized logo. */
              /* eslint-disable-next-line @next/next/no-img-element */
              <img src={logoUrl} alt="" className={css.heroLogo} draggable={false} />
            )}
            <p className={css.heroTitle}>{title}</p>
            {slogan && <p className={css.heroSlogan}>{slogan}</p>}
          </div>
          {photoCount > 0 && slots.map(({ row, column, distance, index }, rank) => {
            const photo = photos[rank % photoCount];
            const pop = (3 + 17 * Math.pow(rank / (slots.length - 1), .35)).toFixed(2);
            const wave = (20.3 + distance * .12).toFixed(2);
            return (
              <div key={index} className={css.cell}
                style={{ gridRow: row, gridColumn: column, animationDelay: pop + "s, " + wave + "s, 23s, 30.6s" }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={photo.url} alt="" draggable={false} className={css.photo} data-group={photo.group || undefined} />
              </div>
            );
          })}
        </div>
        <div className={css.white} aria-hidden="true" />
        <div className={css.end}>
          {closingMessage ? (
            <div className={css.closingMessage} lang="en">
              <p className={css.closingLead}>{closingMessage[0]}</p>
              <p className={css.closingLine}>{closingMessage[1]}</p>
            </div>
          ) : (
            <>
              {wordmark && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img src={wordmark} alt="" className={css.endLogo} draggable={false} />
              )}
              <p className={css.endTitle}>{title}</p>
              {slogan && <p className={css.endSlogan}>{slogan}</p>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
