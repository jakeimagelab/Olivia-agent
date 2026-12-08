import { Suspense } from "react";
import OliviaAdaptiveRoot from "@/components/olivia-mobile/OliviaAdaptiveRoot";

export default async function OliviaBridgePage({ searchParams }: {
  searchParams: Promise<{ remoteFolder?: string | string[] }>;
}) {
  const { remoteFolder } = await searchParams;
  const routeHref = typeof remoteFolder === "string"
    ? `/olivia-bridge?${new URLSearchParams({ remoteFolder })}`
    : "/olivia-bridge";
  return <Suspense fallback={null}><OliviaAdaptiveRoot desktopLaunch={{ appId: "olivia-bridge", routeHref }} /></Suspense>;
}
