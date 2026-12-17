import type { Metadata } from "next";
import { Download } from "lucide-react";
import { notFound } from "next/navigation";
import { findKioskQrPhoto } from "@/lib/photo-share/kiosk/server";
import css from "./PhotoDownload.module.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "현장 사진 받기",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function KioskPhotoDownloadPage({ params }: {
  params: Promise<{ projectSlug: string; photoId: string }>;
}) {
  const { projectSlug, photoId } = await params;
  const result = await findKioskQrPhoto(projectSlug, photoId);
  if (!result) notFound();

  return <main className={css.page}>
    <div className={css.content}>
      <header className={css.header}>
        {result.logo_url && (
          /* The kiosk media route supplies the prepared project logo. */
          /* eslint-disable-next-line @next/next/no-img-element */
          <img className={css.logo} src={result.logo_url} alt="" />
        )}
        <h1>{result.event_name}</h1>
      </header>
      {/* Keep the original kiosk image available for iOS's image save menu. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className={css.photo} src={result.photo.image_url} alt="받을 사진" fetchPriority="high" />
      <a className={css.save} href={result.photo.download_url} download><Download size={20} aria-hidden="true" /> 사진 저장</a>
      <p className={css.hint}>아이폰에서는 사진을 길게 눌러 저장할 수도 있어요.</p>
      <footer className={css.powered} lang="en">Powered by JAKEIMAGELAB</footer>
    </div>
  </main>;
}
