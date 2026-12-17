import type { MetadataRoute } from "next";
import { kioskResponse, requireKioskProject } from "@/lib/photo-share/kiosk/server";
import { kioskAppPresentation } from "../kioskApp";

export const dynamic = "force-dynamic";

export function GET(_request: Request, context: { params: Promise<{ projectSlug: string }> }) {
  return kioskResponse(async () => {
    const { projectSlug } = await context.params;
    const app = kioskAppPresentation(await requireKioskProject("slug", projectSlug));
    const manifest: MetadataRoute.Manifest = {
      id: app.path,
      name: app.name,
      short_name: app.name,
      lang: "ko",
      start_url: app.path,
      scope: app.path,
      display: "fullscreen",
      display_override: ["fullscreen", "standalone"],
      orientation: "any",
      background_color: app.color,
      theme_color: app.color,
      icons: [
        { src: app.icon(192), sizes: "192x192", type: "image/png", purpose: "any" },
        { src: app.icon(512), sizes: "512x512", type: "image/png", purpose: "any" },
      ],
    };
    return Response.json(manifest, {
      headers: { "Content-Type": "application/manifest+json", "Cache-Control": "no-cache" },
    });
  });
}
