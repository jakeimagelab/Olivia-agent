import { memo, useMemo } from "react";
import { kioskMediaUrl, type KioskPhoto } from "@/lib/photo-share/kiosk/types";
import css from "./KioskStandby.module.css";

const COLUMNS = 10;
const ROWS = 12;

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
const photoSlotSet = new Set(photoSlots);

function layoutPhotos(photos: readonly KioskPhoto[]) {
  const occupied = new Set<number>();
  const tiles = [];

  for (const photo of photos) {
    const slot = photo.grid_slot;
    const span = photo.grid_span === 2 ? 2 : 1;
    if (slot == null || !photoSlotSet.has(slot) || occupied.has(slot)) continue;
    if (span === 2 && (columnOf(slot) === COLUMNS || !photoSlotSet.has(slot + 1) || occupied.has(slot + 1))) continue;
    occupied.add(slot);
    if (span === 2) occupied.add(slot + 1);
    tiles.push({ photo, slot, span });
  }

  return { tiles, empty: photoSlots.filter((slot) => !occupied.has(slot)), filled: occupied.size };
}

const StandbyPhoto = memo(function StandbyPhoto({ slot, span, src }: { slot: number; span: number; src: string }) {
  return (
    <div className={css.photo} data-span={span} style={{ gridColumn: columnOf(slot) + " / span " + span, gridRow: rowOf(slot) }}>
      {/* The kiosk media endpoint serves the pre-sized thumbnail. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="" draggable={false} decoding="async" />
    </div>
  );
});

export default function KioskStandby({
  active, slug, title, slogan, logoAssetId, backgroundAssetId, photos, onOpen,
}: {
  active: boolean;
  slug: string;
  title: string;
  slogan?: string;
  logoAssetId: string | null;
  backgroundAssetId?: string | null;
  photos: readonly KioskPhoto[];
  onOpen: () => void;
}) {
  const { tiles, empty, filled } = useMemo(() => layoutPhotos(photos), [photos]);
  const progress = Math.round(filled * 100 / photoSlots.length);
  const backgroundUrl = backgroundAssetId && kioskMediaUrl(slug, "background", backgroundAssetId);

  return (
    <main className={css.screen} data-concealed={!active || undefined} inert={!active}
      style={backgroundUrl ? { backgroundImage: "url(" + JSON.stringify(backgroundUrl) + ")" } : undefined}
      onClick={onOpen} onContextMenu={(event) => event.preventDefault()}>
      <h1 className={css.title}>{title}</h1>
      <div className={css.board} aria-hidden="true">
        {empty.map((slot) => (
          <div className={css.empty} key={slot} style={{ gridColumn: columnOf(slot), gridRow: rowOf(slot) }} />
        ))}
        {tiles.map(({ photo, slot, span }) => (
          <StandbyPhoto key={photo.id} slot={slot} span={span}
            src={photo.image_url ?? kioskMediaUrl(slug, photo.id, photo.asset_id, true)} />
        ))}
      </div>
      <div className={css.center}>
        {logoAssetId && (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img className={css.logo} src={kioskMediaUrl(slug, "logo", logoAssetId)} alt="" draggable={false} />
        )}
        {slogan && <p className={css.slogan}>{slogan}</p>}
        <p className={css.progress} role="progressbar" aria-label="사진 그리드 진행률" aria-valuenow={progress}>
          {progress}%
        </p>
        <button className={css.openButton} type="button">화면을 눌러 내 사진 찾기</button>
      </div>
    </main>
  );
}
