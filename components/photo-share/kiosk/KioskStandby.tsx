import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { kioskMediaUrl, type KioskPhoto } from "@/lib/photo-share/kiosk/types";
import css from "./KioskStandby.module.css";

export type KioskOrientation = "auto" | "portrait" | "landscape";

const COLUMNS = 10;
const ROWS = 12;
const ARRIVAL_DURATION_MS = 600;
const ARRIVAL_INTERVAL_MS = 300;

function rowOf(slot: number) {
  return Math.floor((slot - 1) / COLUMNS) + 1;
}

function columnOf(slot: number) {
  return (slot - 1) % COLUMNS + 1;
}

const photoSlots = Array.from({ length: COLUMNS * ROWS }, (_, index) => index + 1).filter((slot) => {
  const row = rowOf(slot);
  const column = columnOf(slot);
  return row < 5 || row > 8 || column < 4 || column > 7;
});
const photoSlotNumbers = new Map(photoSlots.map((slot, index) => [slot, index + 1]));

function distanceFromCenter(slot: number) {
  const row = rowOf(slot);
  const column = columnOf(slot);
  return Math.max(5 - row, row - 8, 0) ** 2 + Math.max(4 - column, column - 7, 0) ** 2;
}

const centerOutSlots = [...photoSlots].sort((a, b) => distanceFromCenter(a) - distanceFromCenter(b));

function layoutPhotos(photos: readonly KioskPhoto[]) {
  const occupied = new Set<number>();
  const tiles: { photo: KioskPhoto; slot: number; span: 1 | 2 }[] = [];
  const unplaced: { photo: KioskPhoto; span: 1 | 2 }[] = [];

  function fits(slot: number, span: 1 | 2) {
    if (!photoSlotNumbers.has(slot) || occupied.has(slot)) return false;
    return span === 1 || (columnOf(slot) < COLUMNS && photoSlotNumbers.has(slot + 1) && !occupied.has(slot + 1));
  }

  function place(photo: KioskPhoto, slot: number, span: 1 | 2) {
    occupied.add(slot);
    if (span === 2) occupied.add(slot + 1);
    tiles.push({ photo, slot, span });
  }

  for (const photo of photos) {
    const slot = photo.grid_slot;
    const span = photo.grid_span === 2 ? 2 : 1;
    if (slot != null && fits(slot, span)) place(photo, slot, span);
    else unplaced.push({ photo, span });
  }

  // Reuse cells freed when older uploads lose their automatic two-cell span.
  for (const { photo, span } of unplaced.reverse()) {
    if (occupied.size === photoSlots.length) break;
    const slot = centerOutSlots.find((candidate) => fits(candidate, span));
    if (slot !== undefined) place(photo, slot, span);
  }

  return { tiles, empty: photoSlots.filter((slot) => !occupied.has(slot)), filled: occupied.size };
}

type ScreenMotion = {
  arrivals: ReadonlyMap<string, number>;
  celebrationDelay: number | null;
};

const noMotion: ScreenMotion = { arrivals: new Map(), celebrationDelay: null };

function useScreenMotion(slug: string, tiles: ReturnType<typeof layoutPhotos>["tiles"], filled: number, photosReady: boolean) {
  const last = useRef<{ slug: string; ids: ReadonlySet<string>; filled: number } | null>(null);
  const [motion, setMotion] = useState(noMotion);

  useLayoutEffect(() => {
    if (!photosReady) return;
    const previous = last.current;
    const ids = new Set(tiles.map(({ photo }) => photo.id));
    last.current = { slug, ids, filled };
    if (previous?.slug !== slug) {
      setMotion(noMotion);
      return;
    }

    const newIds = Array.from(ids).filter((id) => !previous.ids.has(id));
    const finished = filled === photoSlots.length;
    const justFinished = finished && previous.filled < photoSlots.length;
    setMotion((current) => {
      const celebrationDelay = justFinished
        ? newIds.length > 0 ? (newIds.length - 1) * ARRIVAL_INTERVAL_MS + ARRIVAL_DURATION_MS : 0
        : finished ? current.celebrationDelay : null;

      const arrivals = new Map(Array.from(current.arrivals).filter(([id]) => ids.has(id)));
      newIds.forEach((id, index) => arrivals.set(id, index * ARRIVAL_INTERVAL_MS));

      return newIds.length === 0 && arrivals.size === current.arrivals.size && celebrationDelay === current.celebrationDelay
        ? current
        : { arrivals, celebrationDelay };
    });
  }, [filled, photosReady, slug, tiles]);

  return motion;
}

const StandbyPhoto = memo(function StandbyPhoto({ slot, span, src, delay }: {
  slot: number;
  span: number;
  src: string;
  delay: number | undefined;
}) {
  const style = { gridColumn: columnOf(slot) + " / span " + span, gridRow: rowOf(slot),
    "--arrival-delay": delay === undefined ? undefined : delay + "ms" } as CSSProperties;
  return (
    <div className={css.photo} data-span={span} data-arriving={delay === undefined ? undefined : true} style={style} aria-hidden="true">
      {/* The kiosk media endpoint serves the pre-sized thumbnail. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" draggable={false} decoding="async" />
    </div>
  );
});

export default function KioskStandby({
  active, slug, title, slogan, logoAssetId, backgroundAssetId, photos, photosReady = true,
  orientation = "auto", controls, onOpen,
}: {
  active: boolean;
  slug: string;
  title: string;
  slogan?: string;
  logoAssetId: string | null;
  backgroundAssetId?: string | null;
  photos: readonly KioskPhoto[];
  photosReady?: boolean;
  orientation?: KioskOrientation;
  controls?: ReactNode;
  onOpen?: () => void;
}) {
  const { tiles, empty, filled } = useMemo(() => layoutPhotos(photos), [photos]);
  const { arrivals, celebrationDelay } = useScreenMotion(slug, tiles, filled, photosReady);
  const progress = Math.round(filled * 100 / photoSlots.length);
  const backgroundUrl = backgroundAssetId && kioskMediaUrl(slug, "background", backgroundAssetId);
  const celebrating = celebrationDelay !== null && filled === photoSlots.length;
  const stageViewportRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const viewport = stageViewportRef.current;
    if (!viewport) return;
    const fit = () => {
      viewport.style.setProperty("--stage-viewport-width", viewport.clientWidth + "px");
      viewport.style.setProperty("--stage-viewport-height", viewport.clientHeight + "px");
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  return (
    <main className={css.viewport} data-orientation={orientation} data-concealed={!active || undefined} data-interactive={onOpen ? true : undefined} inert={!active}
      onContextMenu={(event) => event.preventDefault()}>
      {controls && <div className={css.toolbar}>{controls}</div>}
      <div className={css.stageViewport} ref={stageViewportRef} onClick={onOpen}>
        <div className={css.screen} style={backgroundUrl ? { backgroundImage: "url(" + JSON.stringify(backgroundUrl) + ")" } : undefined}>
          <h1 className={css.title}>{title}</h1>
          <div className={css.board}>
            <div className={css.center} data-celebrating={celebrating || undefined}
              style={celebrating ? { "--celebration-delay": celebrationDelay + "ms" } as CSSProperties : undefined}>
              {logoAssetId && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img className={css.logo} src={kioskMediaUrl(slug, "logo", logoAssetId)} alt="" draggable={false} />
              )}
              {slogan && <p className={css.slogan} style={{ "--slogan-length": slogan.length } as CSSProperties}>{slogan}</p>}
              <p className={css.progress} role="progressbar" aria-label="사진 그리드 진행률" aria-valuenow={progress}>
                {progress}<span>%</span>
              </p>
              {onOpen && <button className={css.openButton} type="button">화면을 눌러 내 사진 찾기</button>}
            </div>
            {empty.map((slot) => (
              <div className={css.empty} key={slot} style={{ gridColumn: columnOf(slot), gridRow: rowOf(slot) }} aria-hidden="true">
                {String(photoSlotNumbers.get(slot)).padStart(2, "0")}
              </div>
            ))}
            {tiles.map(({ photo, slot, span }) => (
              <StandbyPhoto key={photo.id} slot={slot} span={span} delay={arrivals.get(photo.id)}
                src={photo.image_url ?? kioskMediaUrl(slug, photo.id, photo.asset_id, true)} />
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}
