import { notFound } from "next/navigation";
import { PersonSelectEventGallery, type EventGalleryEntry } from "@/components/person-select/gallery/PersonSelectEventGallery";
import { isGalleryPublished } from "@/lib/person-select/gallery";
import { findPersonSelectGalleryEvent, galleryPublicEvent } from "@/lib/person-select/galleryServer";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";
export const preferredRegion = ["icn1"];

type PageProps = {
  params: Promise<{ eventSlug: string }>;
  searchParams: Promise<{ view?: string }>;
};

export async function generateMetadata({ params }: PageProps) {
  const { eventSlug } = await params;
  const event = await findPersonSelectGalleryEvent(getSupabaseAdmin(), eventSlug);
  const title = event?.title ?? "행사 사진 갤러리";
  const description = `${title} 현장 사진과 내 사진을 확인하세요.`;
  return { title, description, openGraph: { title, description, siteName: title }, robots: { index: false, follow: false } };
}

export default async function EventGalleryPage({ params, searchParams }: PageProps) {
  const [{ eventSlug }, { view }] = await Promise.all([params, searchParams]);
  const event = await findPersonSelectGalleryEvent(getSupabaseAdmin(), eventSlug);
  if (!event) notFound();
  const initialView: EventGalleryEntry = view === "mine" || view === "shared" || view === "login" ? view : "landing";
  return <PersonSelectEventGallery key={eventSlug}
    slug={eventSlug} event={galleryPublicEvent(event)} published={isGalleryPublished(event)} initialView={initialView} />;
}
