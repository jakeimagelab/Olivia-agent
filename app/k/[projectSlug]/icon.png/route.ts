import { readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { KIOSK_BUCKET, kioskLogoPath } from "@/lib/photo-share/kiosk/images";
import { kioskResponse, requireKioskProject } from "@/lib/photo-share/kiosk/server";
import { getSupabaseAdmin } from "@/lib/supabase";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request, context: { params: Promise<{ projectSlug: string }> }) {
  return kioskResponse(async () => {
    const { projectSlug } = await context.params;
    const project = await requireKioskProject("slug", projectSlug);
    const params = new URL(request.url).searchParams;
    const requestedSize = params.get("size");
    const size = requestedSize === "192" ? 192 : requestedSize === "512" ? 512 : 180;
    const version = project.logo_asset_id ?? "default";
    let logo: Buffer;
    if (project.logo_asset_id) {
      const { data, error } = await getSupabaseAdmin().storage.from(KIOSK_BUCKET)
        .download(kioskLogoPath(project.id, project.logo_asset_id));
      if (error) throw error;
      logo = Buffer.from(await data.arrayBuffer());
    } else {
      logo = await readFile(join(process.cwd(), "public/assets/photoclinic-logo.png"));
    }

    const inset = Math.round(size * .12);
    const logoSize = size - 2 * inset;
    const png = await sharp(logo, { limitInputPixels: 2_000_000 })
      .resize(logoSize, logoSize, { fit: "contain", background: "#fff" })
      .flatten({ background: "#fff" })
      .extend({ top: inset, right: inset, bottom: inset, left: inset, background: "#fff" })
      .png()
      .toBuffer();

    return new Response(Uint8Array.from(png), {
      headers: {
        "Content-Type": "image/png",
        "Cache-Control": params.get("v") === version ? "public, max-age=31536000, immutable" : "no-cache",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
