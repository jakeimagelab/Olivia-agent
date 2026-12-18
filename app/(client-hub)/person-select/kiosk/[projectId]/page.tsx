import { notFound, redirect } from "next/navigation";

export const metadata = { title: "현장 키오스크 관리", robots: { index: false, follow: false } };

export default async function KioskAdminPage({ params, searchParams }: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const [{ projectId }, { tab }] = await Promise.all([params, searchParams]);
  if (!/^[a-f0-9-]{36}$/i.test(projectId)) notFound();
  const routeHref = "/person-select/kiosk/" + projectId + (tab === "screen" ? "?tab=screen" : "");
  redirect("/?" + new URLSearchParams({ oliviaApp: "person-select", returnTo: routeHref }).toString());
}
