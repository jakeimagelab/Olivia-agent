import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as XLSX from "xlsx";
import { PersonSelectEventGallery } from "@/components/person-select/gallery/PersonSelectEventGallery";
import { resolveGalleryDeliveryOwner, publicGalleryBrand } from "@/lib/person-select/gallery";
import { galleryAttendeeCsv, parseGalleryRoster, planGalleryAttendees } from "@/lib/person-select/galleryRoster";
import { createRunnerInvocation } from "@/lib/remote-jobs/node/workerRunnerInvocation";
import { normalizePersonSelectRequestPayload } from "@/lib/remote-jobs/personSelectRequestPayload";

const eventId = "f35b1351-084b-4078-a122-02ffcf161111";
const personId = "f35b1351-084b-4078-a122-02ffcf162222";

describe("event gallery setup", () => {
  it("reuses exact names from prefixes or folders and leaves ambiguous names for manual assignment", () => {
    const people = [
      { id: "a", displayName: "이연호" }, { id: "b", displayName: "한미래" },
      { id: "c", displayName: "박진우" }, { id: "d", displayName: "박진우" },
    ];
    expect(resolveGalleryDeliveryOwner({ fileName: "이연호_004.JPG", parentFolderName: "한미래" }, people))
      .toMatchObject({ personId: "a", method: "filename" });
    expect(resolveGalleryDeliveryOwner({ fileName: "004.JPG", parentFolderName: "한미래" }, people))
      .toMatchObject({ personId: "b", method: "folder" });
    expect(resolveGalleryDeliveryOwner({ fileName: "박진우_004.JPG", parentFolderName: "박진우" }, people).personId).toBeNull();
  });

  it("imports CSV PINs with leading zeros and preserves attendee identifiers on retry", () => {
    const bytes = new TextEncoder().encode("\uFEFF이름,병원명,전화번호\r\n김사진,새빛의원,010-1234-0007");
    const rows = parseGalleryRoster(bytes, "attendees.csv");
    const data = { rows, eventId, secret: "test", pinMode: "phone" as const };
    const first = planGalleryAttendees({ ...data, existing: [] });
    expect(first.inserts).toEqual([{
      id: expect.any(String), event_id: eventId, display_name: "김사진", login_name: "김사진", group_label: "새빛의원", pin_code: "0007",
    }]);
    expect(galleryAttendeeCsv(first.inserts)).toContain('"김사진","새빛의원","0007"');
    expect(planGalleryAttendees({ ...data, existing: first.inserts })).toMatchObject({ inserts: [], existingCount: 1 });
    expect(JSON.stringify(first.inserts)).not.toContain("01012340007");
  });

  it("imports xlsx name and hospital rows with random unique four-digit PINs", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["이름", "병원명", "전화번호"], ["김사진", "새빛의원", "01012340007"], ["김사진", "열린의원", "01012340008"],
    ]), "명단");
    const rows = parseGalleryRoster(new Uint8Array(XLSX.write(workbook, { bookType: "xlsx", type: "array" })), "attendees.xlsx");
    const { inserts } = planGalleryAttendees({ rows, eventId, secret: "test", pinMode: "random", existing: [] });
    expect(inserts.map((row) => row.group_label)).toEqual(["새빛의원", "열린의원"]);
    expect(inserts.every((row) => /^\d{4}$/u.test(row.pin_code))).toBe(true);
    expect(new Set(inserts.map((row) => row.pin_code)).size).toBe(2);
    expect(new Set(inserts.map((row) => row.id)).size).toBe(2);
  });

  it("rejects conflicting phone PINs without changing them and neutralizes formulas in exported names", () => {
    const rows = parseGalleryRoster(new TextEncoder().encode("이름,병원명,전화번호\n홍길동,가병원,010-1234-0007\n고길동,나병원,010-5678-0007"), "attendees.csv");
    expect(() => planGalleryAttendees({ rows, eventId, secret: "test", pinMode: "phone", existing: [] })).toThrow("3행");
    expect(galleryAttendeeCsv([{ id: personId, display_name: "=2+2", group_label: '가"나', pin_code: "0007" }])).toContain(`"'=2+2","가""나","0007"`);
  });

  it("keeps gallery-specific worker arguments separate from review jobs and rejects invalid assignments", () => {
    const common = { event_id: eventId, source_relative_path: "root-0/포토존", delivery_kind: "portrait" };
    const payload = normalizePersonSelectRequestPayload("PERSON_SELECT_GALLERY_IMPORT", {
      ...common, source_file: "첫째/0007.JPG", person_id: personId,
    });
    const command = createRunnerInvocation({ action: "PERSON_SELECT_GALLERY_IMPORT", payload: payload ?? {} }, process.cwd());
    expect(command?.args).toEqual(expect.arrayContaining(["--delivery-kind", "portrait", "--source-file", "첫째/0007.JPG", "--person-id", personId]));
    expect(() => normalizePersonSelectRequestPayload("PERSON_SELECT_GALLERY_IMPORT", {
      ...common, source_file: "../0007.JPG", person_id: personId,
    })).toThrow();
    expect(() => normalizePersonSelectRequestPayload("PERSON_SELECT_GALLERY_IMPORT", {
      ...common, delivery_kind: "sketch", source_file: "0007.JPG", person_id: personId,
    })).toThrow();

    const download = { event_id: eventId, photo_count: 2, fingerprint: "a".repeat(32), scope_key: "gallery:test" };
    const downloadPayload = normalizePersonSelectRequestPayload("PERSON_SELECT_GALLERY_DOWNLOAD", { ...download, gallery_scope: "group" });
    expect(createRunnerInvocation({ action: "PERSON_SELECT_GALLERY_DOWNLOAD", payload: downloadPayload ?? {} }, process.cwd())?.args)
      .toEqual(expect.arrayContaining(["--gallery-scope", "group"]));
    expect(() => normalizePersonSelectRequestPayload("PERSON_SELECT_GALLERY_DOWNLOAD", { ...download, gallery_scope: "mine" })).toThrow();
    expect(createRunnerInvocation({ action: "PERSON_SELECT_DELIVERY_IMPORT", payload: common }, process.cwd())?.args).not.toContain("--delivery-kind");
  });

  it("keeps the public landing and PIN entry available with no admin branding or credential options", () => {
    const event = { title: "INFINITY", brand_settings: publicGalleryBrand({
      logoUrl: "javascript:alert(1)", tagline: "Know First,\nOwn Next", pinMode: "phone", previewWatermark: true,
    }, "infinity") };
    expect(event.brand_settings).not.toHaveProperty("pinMode");
    const landing = renderToStaticMarkup(createElement(PersonSelectEventGallery, { slug: "infinity", event, published: true }));
    const login = renderToStaticMarkup(createElement(PersonSelectEventGallery, { slug: "infinity", event, published: true, initialView: "login" }));
    expect(landing).toContain("Know First,");
    expect(landing).toContain("사진 보러 가기");
    expect(login).toContain('inputMode="numeric"');
    expect(login).toContain('maxLength="4"');
    expect(login).not.toMatch(/olivia|javascript:/i);
    expect(login).toContain("Powered by PhotoClinic");
  });

  it("creates a manual migration with legacy defaults and photo-kind ownership constraints", () => {
    const migration = readFileSync(new URL("../supabase/migrations/20261201090000_person_select_event_gallery.sql", import.meta.url), "utf8");
    expect(migration).toMatch(/delivery_mode text not null default 'review'/);
    expect(migration).toMatch(/\('portrait', 'closeup'\) and person_id is not null/);
    expect(migration).toMatch(/\('speaker', 'sketch', 'group'\) and person_id is null/);
    expect(migration.trim()).toMatch(/notify pgrst, 'reload schema';$/);
  });
});
