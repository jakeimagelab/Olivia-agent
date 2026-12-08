import { Suspense } from "react";
import OliviaAdaptiveRoot from "@/components/olivia-mobile/OliviaAdaptiveRoot";

export default async function OliviaBridgePage({ searchParams }: {
  searchParams: Promise<{ remoteFolder?: string | string[]; chat?: string | string[] }>;
}) {
  const { remoteFolder, chat } = await searchParams;
  const query = new URLSearchParams();
  if (typeof remoteFolder === "string") query.set("remoteFolder", remoteFolder);
  if (typeof chat === "string") query.set("chat", chat);
  const routeHref = query.size ? `/olivia-bridge?${query}` : "/olivia-bridge";
  return <Suspense fallback={null}><OliviaAdaptiveRoot desktopLaunch={{ appId: "olivia-bridge", routeHref }} /></Suspense>;
}
