import { notFound } from "next/navigation";
import KioskScreen from "@/components/photo-share/kiosk/KioskScreen";
import { findKioskProject } from "@/lib/photo-share/kiosk/server";

export const dynamic = "force-dynamic";
export const metadata = { title: "현장 사진", robots: { index: false, follow: false } };

export default async function KioskPage({ params, searchParams }: {
  params: Promise<{ projectSlug: string }>;
  searchParams: Promise<{ screen?: string | string[] }>;
}) {
  const [{ projectSlug }, query] = await Promise.all([params, searchParams]);
  const project = await findKioskProject("slug", projectSlug);
  if (!project) notFound();
  return <KioskScreen project={project} screen={query.screen === "1"} />;
}
