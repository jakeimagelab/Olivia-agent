import { notFound } from "next/navigation";
import { StandaloneBridgePhotoTool } from "@/components/photo-workspace/StandaloneBridgePhotoTool";
import { resolveBridgeStandaloneTool } from "@/lib/photo-bridge/photoToolLink";

export default async function PhotoToolPage({ params, searchParams }: {
  params: Promise<{ tool: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { tool } = await params;
  if (!resolveBridgeStandaloneTool(tool)) notFound();
  const input = await searchParams;
  const query = new URLSearchParams();
  for (const name of ["folder", "selection", "local", "whole", "run", "handoff"]) {
    const value = input[name];
    if (typeof value === "string") query.set(name, value);
  }
  return <StandaloneBridgePhotoTool href={`/photo-tools/${tool}?${query}`} />;
}
