import { PersonSelectMobileCategory } from "@/components/person-select/PersonSelectMobileCategory";

export default async function Page({ params, searchParams }: {
  params: Promise<{ eventSlug: string; category: string }>;
  searchParams: Promise<{ folder?: string | string[] }>;
}) {
  const [{ eventSlug, category }, { folder }] = await Promise.all([params, searchParams]);
  const index = typeof folder === "string" && /^[0-9]+$/.test(folder) ? Number(folder) : undefined;
  return <PersonSelectMobileCategory slug={eventSlug} categoryKey={category} initialFolderIndex={index} />;
}
