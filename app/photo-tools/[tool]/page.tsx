import { Suspense } from "react";
import { notFound } from "next/navigation";
import OliviaAdaptiveRoot from "@/components/olivia-mobile/OliviaAdaptiveRoot";
import { resolveBridgeStandaloneTool } from "@/lib/photo-bridge/photoToolLink";

export default async function PhotoToolPage({ params, searchParams }: {
  params: Promise<{ tool: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tool } = await params;
  if (!resolveBridgeStandaloneTool(tool)) notFound();
  const input = await searchParams;
  const query = new URLSearchParams();
  for (const name of ["folder", "selection", "local", "whole", "run", "handoff", "chat"]) {
    const value = input[name];
    if (typeof value === "string") query.set(name, value);
  }
  return <Suspense fallback={null}>
    <OliviaAdaptiveRoot desktopLaunch={{ appId: "photo-workspace", routeHref: `/photo-tools/${tool}?${query}` }} />
  </Suspense>;
}
