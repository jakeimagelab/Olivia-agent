import KioskAdmin from "@/components/photo-share/kiosk/KioskAdmin";

export const metadata = { title: "현장 키오스크 관리", robots: { index: false, follow: false } };

export default async function KioskAdminPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <KioskAdmin projectId={projectId} />;
}
