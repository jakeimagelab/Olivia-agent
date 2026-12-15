import KioskAdmin from "@/components/photo-share/kiosk/KioskAdmin";

export const metadata = { title: "현장 키오스크 관리", robots: { index: false, follow: false } };

export default async function KioskAdminPage({ params, searchParams }: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const [{ projectId }, { tab }] = await Promise.all([params, searchParams]);
  return <KioskAdmin projectId={projectId} initialTab={tab === "screen" ? "screen" : "requests"} />;
}
