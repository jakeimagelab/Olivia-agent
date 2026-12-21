import type { Metadata, Viewport } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import KioskScreen, { ResponsiveKioskScreen } from "@/components/photo-share/kiosk/KioskScreen";
import { findKioskProject } from "@/lib/photo-share/kiosk/server";
import { kioskAppPresentation } from "./kioskApp";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ projectSlug: string }>;
  searchParams: Promise<{ screen?: string | string[] }>;
};

const getProject = cache((slug: string) => findKioskProject("slug", slug));
const robots = { index: false, follow: false };

function hasPhoneGallery(slug: string, screen: string | string[] | undefined) {
  return slug === "kearney2026" && screen !== "1";
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { projectSlug } = await params;
  const project = await getProject(projectSlug);
  if (!project) return { title: "현장 사진", robots };
  const app = kioskAppPresentation(project);
  return {
    title: app.name,
    robots,
    manifest: app.path + "/manifest.webmanifest",
    appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: app.name },
    other: { "apple-mobile-web-app-capable": "yes" },
    icons: {
      icon: { url: app.icon(192), sizes: "192x192", type: "image/png" },
      apple: { url: app.icon(180), sizes: "180x180", type: "image/png" },
    },
  };
}

export async function generateViewport({ params, searchParams }: Props): Promise<Viewport> {
  const [{ projectSlug }, query] = await Promise.all([params, searchParams]);
  const project = await getProject(projectSlug);
  const allowZoom = hasPhoneGallery(projectSlug, query.screen);
  return {
    width: "device-width",
    initialScale: 1,
    maximumScale: allowZoom ? 5 : 1,
    userScalable: allowZoom,
    viewportFit: "cover",
    themeColor: project ? kioskAppPresentation(project).color : "#26306E",
  };
}

export default async function KioskPage({ params, searchParams }: Props) {
  const [{ projectSlug }, query] = await Promise.all([params, searchParams]);
  const project = await getProject(projectSlug);
  if (!project) notFound();
  if (hasPhoneGallery(projectSlug, query.screen)) return <ResponsiveKioskScreen project={project} />;
  return <KioskScreen project={project} screen={query.screen === "1"} />;
}
