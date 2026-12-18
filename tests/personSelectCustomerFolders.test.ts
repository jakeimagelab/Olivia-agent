import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getSupabaseAdmin } from "@/lib/supabase";
import { GET } from "@/app/api/pick/[eventSlug]/images/route";

vi.mock("@/lib/supabase", () => ({ getSupabaseAdmin: vi.fn() }));
vi.mock("@/lib/person-select/server", () => ({
  getPublicSessionContext: async () => ({ event: { id: "project", categories: [{ key: "photo" }] }, person: { id: "person" } }),
  signedImageUrls: async () => new Map(),
}));

it("lists all three authorized subfolders before the first 72 photos and reaches every last photo", async () => {
  const sets = [["개인", 175], ["셔츠(가운)", 155], ["스크럽(가운)", 187]] as const;
  let order = 0;
  const rows = sets.flatMap(([folder, count]) => Array.from({ length: count }, (_, index) => ({
    id: "00000000-0000-4000-a000-" + String(++order).padStart(12, "0"),
    original_file_name: index + ".jpg", source_rel_path: `고객/${folder}/${index}.jpg`, sort_order: order,
  })));
  const db = createClient("https://mock.invalid", "unused", { global: { fetch: async (input) => {
    const params = new URL(String(input)).searchParams;
    expect(params.get("owner_person_id")).toBe("eq.person");
    expect(params.get("category_key")).toBe("eq.photo");
    expect(params.get("event_id")).toBe("eq.project");
    return Response.json(rows);
  } } });
  vi.mocked(getSupabaseAdmin).mockReturnValue(db as ReturnType<typeof getSupabaseAdmin>);
  const query = async (params: Record<string, string>) => {
    const response = await GET(new NextRequest("http://localhost/api/pick/test/images?" + new URLSearchParams({
      category: "photo", limit: "72", variant: "thumbnail", ...params,
    })), { params: Promise.resolve({ eventSlug: "test" }) });
    expect(response.status).toBe(200);
    return response.json();
  };
  const first = await query({ folders: "1" });
  expect(first.home).toBe("고객");
  expect(first.images).toHaveLength(0);
  expect(first.manifest.folders.slice(1).map((f: { name: string; totalCount: number }) => [f.name, f.totalCount])).toEqual(sets);
  for (const [folder, count] of sets) {
    const ids: string[] = [];
    let cursor = "";
    do {
      const page = await query({ folder: "고객/" + folder, cursor });
      ids.push(...page.images.map((image: { id: string }) => image.id));
      cursor = page.nextCursor;
    } while (cursor && ids.length < 600);
    expect(ids).toHaveLength(count);
    expect(ids).toEqual(rows.filter((r) => r.source_rel_path.startsWith("고객/" + folder + "/")).map((r) => r.id));
  }
  expect((await query({ folder: "다른고객/개인" })).images).toHaveLength(0);
});
