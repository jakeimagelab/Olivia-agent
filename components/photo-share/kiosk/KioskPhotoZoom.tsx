"use client";

import { useEffect, useRef, useState } from "react";
import { kioskMediaUrl, type KioskPhoto } from "@/lib/photo-share/kiosk/types";
import css from "./KioskPhotoZoom.module.css";

const IDLE_MS = 30_000;

function PhotoQr({ url }: { url: string }) {
  const [image, setImage] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    async function generate() {
      try {
        const { default: qr } = await import("qrcode");
        const image = await qr.toDataURL(url, { width: 380, margin: 4, errorCorrectionLevel: "M" });
        if (active) setImage(image);
      } catch {
        if (active) setFailed(true);
      }
    }
    void generate();
    return () => { active = false; };
  }, [url]);

  return <section className={css.qrBox} aria-labelledby="kiosk-photo-qr-title">
    <div className={css.qrImage}>
      {image ? (
        /* The code is generated offline in this browser. */
        /* eslint-disable-next-line @next/next/no-img-element */
        <img src={image} alt="이 사진을 받는 QR 코드" width={190} height={190} />
      ) : <p role="status">{failed ? "QR을 만들지 못했어요." : "QR 만드는 중…"}</p>}
    </div>
    <div>
      <h2 id="kiosk-photo-qr-title">QR을 찍어 사진을 받아가세요</h2>
      <p>휴대폰 카메라로 찍으면 이 사진이 열려요.<br />저장하거나 바로 공유할 수 있어요.</p>
    </div>
  </section>;
}

export default function KioskPhotoZoom({ slug, title, logoAssetId, photo, qrEnabled, onClose }: {
  slug: string;
  title: string;
  logoAssetId: string | null;
  photo: KioskPhoto;
  qrEnabled: boolean;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const qrUrl = `https://olivia.photoclinic.kr/k/${encodeURIComponent(slug)}/p/${encodeURIComponent(photo.id)}`;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    let timeout: ReturnType<typeof setTimeout>;
    const activity = ["pointerdown", "keydown", "wheel"] as const;
    const renew = () => {
      clearTimeout(timeout);
      timeout = setTimeout(onClose, IDLE_MS);
    };
    renew();
    for (const event of activity) dialog.addEventListener(event, renew, { passive: true });
    return () => {
      clearTimeout(timeout);
      for (const event of activity) dialog.removeEventListener(event, renew);
      if (dialog.open) dialog.close();
    };
  }, [onClose]);

  return <dialog ref={dialogRef} className={css.zoom} aria-label="사진 크게 보기"
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header className={css.top}>
      <button className={css.close} type="button" aria-label="닫기" onClick={onClose}>✕ 닫기</button>
      {logoAssetId && (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img className={css.logo} src={kioskMediaUrl(slug, "logo", logoAssetId)} alt="" draggable={false} />
      )}
      <span className={css.spacer} aria-hidden="true" />
    </header>
    <div className={css.photo} data-no-qr={qrEnabled ? undefined : true}>
      {/* The media route serves the existing full-size kiosk image. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={kioskMediaUrl(slug, photo.id, photo.asset_id)} alt="선택한 사진" draggable={false} />
    </div>
    {qrEnabled && <PhotoQr key={qrUrl} url={qrUrl} />}
    <p className={css.event}>{title}</p>
    <p className={css.powered} lang="en">Powered by JAKEIMAGELAB</p>
  </dialog>;
}
