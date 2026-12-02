import type { NextRequest } from "next/server";
import { isAdminSession } from "@/lib/passkey";
import { findPersonSelectGalleryEvent, galleryPublicEvent } from "@/lib/person-select/galleryServer";
import { signedImageUrl } from "@/lib/person-select/server";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ eventSlug: string; asset: string; assetId: string }> }) {
  const { eventSlug, asset, assetId } = await params;
  if ((asset !== "logo" && asset !== "key-visual") || !/^[\da-f]{32}$/iu.test(assetId)) return new Response(null, { status: 404 });
  const event = await findPersonSelectGalleryEvent(getSupabaseAdmin(), eventSlug);
  if (!event) return new Response(null, { status: 404 });
  const brand = galleryPublicEvent(event).brand_settings;
  const storedUrl = asset === "logo" ? brand.logoUrl : brand.keyVisualUrl;
  if (storedUrl !== `/api/pick/${encodeURIComponent(eventSlug)}/gallery/brand/${asset}/${assetId}` && !isAdminSession(request)) {
    return new Response(null, { status: 404 });
  }
  const url = await signedImageUrl(`${event.id}/gallery-brand/${asset}/${assetId}.jpg`);
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "private, no-store" } });
}
