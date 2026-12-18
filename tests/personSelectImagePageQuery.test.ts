import { describe, expect, it } from "vitest";
import { encodePersonSelectImageCursor } from "../lib/person-select/imagePaging";
import { parsePersonSelectImagePageQuery } from "../lib/person-select/server/imageRepository";

describe("person-select public image page query", () => {
  it("uses the 72-image default and normalizes NFC folder paths", () => {
    const params = new URLSearchParams({ location: "folder", folder: "가" });
    expect(parsePersonSelectImagePageQuery(params)).toMatchObject({
      location: "folder",
      folderPath: "가",
      limit: 72,
    });
  });

  it("caps oversized pages and accepts a valid cursor", () => {
    const cursor = encodePersonSelectImageCursor({ sort_order: 10, id: "00000000-0000-4000-8000-000000000010" });
    const params = new URLSearchParams({ location: "all", limit: "999", cursor });
    expect(parsePersonSelectImagePageQuery(params)).toMatchObject({ limit: 120, cursor });
  });

  it("rejects invalid locations, limits, folders, and cursors", () => {
    expect(() => parsePersonSelectImagePageQuery(new URLSearchParams({ location: "root" }))).toThrow("위치");
    expect(() => parsePersonSelectImagePageQuery(new URLSearchParams({ limit: "0" }))).toThrow("크기");
    expect(() => parsePersonSelectImagePageQuery(new URLSearchParams({ location: "folder", folder: "../C1" }))).toThrow("경로");
    expect(() => parsePersonSelectImagePageQuery(new URLSearchParams({ cursor: "broken" }))).toThrow("위치");
  });
});

it("uses the same literal folder filter for the shared gallery page and count", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  const { loadPersonSelectImagePage } = await import("@/lib/person-select/server/imageRepository");
  const queries: string[][] = [];
  const db = createClient("https://mock.invalid", "unused", {
    global: { fetch: async (url, init) => {
      queries.push(new URL(String(url)).searchParams.getAll("source_rel_path"));
      return new Response(init?.method === "HEAD" ? null : "[]", { headers: { "Content-Range": "*/0" } });
    } },
  });
  await loadPersonSelectImagePage(db, "event", { location: "folder", folderPath: "A_1/100% (작업)+[1]*" });
  expect(queries).toHaveLength(2);
  expect(queries[0]).toEqual(queries[1]);
  const direct = new RegExp(queries[0].find((value) => value.startsWith("match."))!.slice(6));
  expect(direct.test("A_1/100% (작업)+[1]*/one.jpg")).toBe(true);
  expect(direct.test("AB1/100% (작업)+[1]*/one.jpg")).toBe(false);
  expect(direct.test("A_1/100% (작업)+[1]*/하위/one.jpg")).toBe(false);
});
