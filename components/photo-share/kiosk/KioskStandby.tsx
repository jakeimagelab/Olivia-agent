import { RefreshCw } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { isLegacyKioskGrid, kioskGridSettings, kioskMediaUrl, type KioskGridSettings, type KioskPhoto } from "@/lib/photo-share/kiosk/types";
import {
  kioskGridColumn,
  kioskGridRow,
  kioskStandbyHasPortraitCells,
  layoutKioskStandbyGrid,
  type KioskStandbyTile,
} from "@/lib/photo-share/kiosk/standbyGrid";
import css from "./KioskStandby.module.css";

export type KioskOrientation = "auto" | "portrait" | "landscape";

const ARRIVAL_DURATION_MS = 600;
const ARRIVAL_INTERVAL_MS = 300;

type ScreenMotion = {
  arrivals: ReadonlyMap<string, number>;
  celebrationDelay: number | null;
};

const noMotion: ScreenMotion = { arrivals: new Map(), celebrationDelay: null };

function useScreenMotion(layoutKey: string, tiles: readonly KioskStandbyTile[], filled: number, capacity: number, photosReady: boolean) {
  const last = useRef<{ layoutKey: string; ids: ReadonlySet<string>; filled: number } | null>(null);
  const [motion, setMotion] = useState(noMotion);

  useLayoutEffect(() => {
    if (!photosReady) return;
    const previous = last.current;
    const ids = new Set(tiles.map(({ photo }) => photo.id));
    last.current = { layoutKey, ids, filled };
    if (previous?.layoutKey !== layoutKey) {
      setMotion(noMotion);
      return;
    }

    const newIds = Array.from(ids).filter((id) => !previous.ids.has(id));
    const finished = capacity > 0 && filled === capacity;
    const justFinished = finished && previous.filled < capacity;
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
  }, [capacity, filled, layoutKey, photosReady, tiles]);

  return motion;
}

const StandbyPhoto = memo(function StandbyPhoto({ photo, slot, span, columns, src, delay, onOpenPhoto }: KioskStandbyTile & {
  columns: number;
  src: string;
  delay: number | undefined;
  onOpenPhoto?: (photo: KioskPhoto) => void;
}) {
  const style = {
    gridColumn: kioskGridColumn(slot, columns) + " / span " + span,
    gridRow: kioskGridRow(slot, columns),
    "--arrival-delay": delay === undefined ? undefined : delay + "ms",
  } as CSSProperties;
  const attributes = {
    className: css.photo,
    "data-horizontal": photo.is_horizontal || undefined,
    "data-arriving": delay === undefined ? undefined : true,
    style,
  };
  // The kiosk media endpoint serves the pre-sized thumbnail.
  // eslint-disable-next-line @next/next/no-img-element
  const image = <img src={src} alt="" draggable={false} decoding="async" />;

  if (onOpenPhoto) {
    return <button {...attributes} type="button" aria-label="사진 크게 보기" onClick={(event) => {
      event.stopPropagation();
      onOpenPhoto(photo);
    }}>{image}</button>;
  }
  return <div {...attributes} aria-hidden="true">{image}</div>;
});

export default function KioskStandby({
  active, slug, title, slogan, logoAssetId, backgroundAssetId, photos, photosReady = true,
  orientation = "auto", grid, controls, onOpen, onOpenPhoto, onRefresh, refreshing = false,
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
  grid?: Partial<KioskGridSettings>;
  controls?: ReactNode;
  onOpen?: () => void;
  onOpenPhoto?: (photo: KioskPhoto) => void;
  onRefresh?: () => void;
  refreshing?: boolean;
}) {
  const settings = useMemo(() => kioskGridSettings(grid ?? {}), [grid]);
  const { grid_columns: columns, grid_rows: rows, grid_center_column: centerColumn, grid_center_row: centerRow,
    grid_center_width: centerWidth, grid_center_height: centerHeight, grid_theme: theme } = settings;
  const light = theme === "light";
  const legacy = isLegacyKioskGrid(settings);
  const [autoLandscape, setAutoLandscape] = useState(false);
  const landscape = orientation === "landscape" || (orientation === "auto" && autoLandscape);
  const portraitCells = kioskStandbyHasPortraitCells(settings, landscape);
  const { tiles, empty, filled, capacity, slotNumbers } = useMemo(
    () => layoutKioskStandbyGrid(photos, settings, portraitCells), [photos, portraitCells, settings],
  );
  const layoutKey = [slug, theme, columns, rows, centerColumn, centerRow, centerWidth, centerHeight, portraitCells].join(":");
  const { arrivals, celebrationDelay } = useScreenMotion(layoutKey, tiles, filled, capacity, photosReady);
  const progress = capacity ? Math.round(filled * 100 / capacity) : 0;
  const backgroundUrl = backgroundAssetId && kioskMediaUrl(slug, "background", backgroundAssetId);
  const celebrating = celebrationDelay !== null && filled === capacity;
  const stageViewportRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const viewport = stageViewportRef.current;
    if (!viewport) return;
    const orientationQuery = window.matchMedia("(orientation: landscape)");
    const fit = () => {
      setAutoLandscape(orientationQuery.matches);
      viewport.style.setProperty("--stage-viewport-width", viewport.clientWidth + "px");
      viewport.style.setProperty("--stage-viewport-height", viewport.clientHeight + "px");
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(viewport);
    orientationQuery.addEventListener("change", fit);
    return () => {
      observer.disconnect();
      orientationQuery.removeEventListener("change", fit);
    };
  }, []);

  return (
    <main className={css.viewport} data-theme={theme} data-legacy={legacy || undefined} data-orientation={orientation}
      data-concealed={!active || undefined} data-interactive={onOpen ? true : undefined} inert={!active}
      onContextMenu={(event) => event.preventDefault()}>
      {controls && <div className={css.toolbar}>{controls}</div>}
      <div className={css.stageViewport} ref={stageViewportRef} onClick={onOpen}>
        <div className={css.screen} style={backgroundUrl ? { backgroundImage: "url(" + JSON.stringify(backgroundUrl) + ")" } : undefined}>
          <h1 className={css.title}>{title}</h1>
          <div className={css.board} style={{ "--grid-columns": columns, "--grid-rows": rows } as CSSProperties}>
            <div className={css.center} data-celebrating={celebrating || undefined} style={{
              gridColumn: centerColumn + " / span " + centerWidth,
              gridRow: centerRow + " / span " + centerHeight,
              "--celebration-delay": celebrating ? celebrationDelay + "ms" : undefined,
            } as CSSProperties}>
              {logoAssetId && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img className={css.logo} src={kioskMediaUrl(slug, "logo", logoAssetId)} alt="" draggable={false} />
              )}
              {light ? <p className={css.eventTitle}>{slogan?.trim() || title}</p> : slogan && (
                <p className={css.slogan} style={{ "--slogan-length": slogan.length } as CSSProperties}>{slogan}</p>
              )}
              <p className={css.progress} role="progressbar" aria-label="사진 그리드 진행률" aria-valuenow={progress}>
                {progress}<span>%</span>
              </p>
              {!light && onOpen && <button className={css.openButton} type="button">화면을 눌러 내 사진 찾기</button>}
            </div>
            {empty.map((slot) => (
              <div className={css.empty} key={slot} style={{ gridColumn: kioskGridColumn(slot, columns), gridRow: kioskGridRow(slot, columns) }} aria-hidden="true">
                {String(slotNumbers.get(slot)).padStart(light ? 3 : 2, "0")}
              </div>
            ))}
            {tiles.map(({ photo, slot, span }) => (
              <StandbyPhoto key={photo.id} photo={photo} slot={slot} span={span} columns={columns} delay={arrivals.get(photo.id)}
                onOpenPhoto={onOpenPhoto} src={photo.image_url ?? kioskMediaUrl(slug, photo.id, photo.asset_id, true)} />
            ))}
          </div>
          {onRefresh ? <footer className={css.standbyFooter}>
            <p className={css.powered} lang="en">Powered by JAKEIMAGELAB</p>
            <button className={css.refreshButton} type="button" disabled={refreshing} aria-busy={refreshing} onClick={(event) => {
              event.stopPropagation();
              onRefresh();
            }}>
              <RefreshCw size={15} aria-hidden="true" />새로고침
            </button>
          </footer> : <p className={css.powered} lang="en">Powered by JAKEIMAGELAB</p>}
        </div>
      </div>
    </main>
  );
}
