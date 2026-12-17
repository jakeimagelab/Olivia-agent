import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { preload } from "react-dom";
import { findKioskQrPhoto } from "@/lib/photo-share/kiosk/server";
import { SaveablePhoto } from "./SaveablePhoto";
import css from "./PhotoDownload.module.css";

export const dynamic = "force-dynamic";
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  userScalable: true,
  viewportFit: "cover",
};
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

  preload(result.photo.preview_url, { as: "image", crossOrigin: "anonymous", fetchPriority: "high" });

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
      <SaveablePhoto key={result.photo.image_url} fileName={result.photo.file_name} previewUrl={result.photo.preview_url}
        imageUrl={result.photo.image_url} downloadUrl={result.photo.download_url} />
      <footer className={css.powered} lang="en">Powered by JAKEIMAGELAB</footer>
    </div>
  </main>;
}
