import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as XLSX from "xlsx";
import { isKakaoTalkBrowser, PersonSelectEventGallery, resolveEventGalleryDefaultView } from "@/components/person-select/gallery/PersonSelectEventGallery";
import { downloadGalleryFiles, isGalleryAppleMobile, type GalleryReadyDownload } from "@/components/person-select/gallery/eventGalleryClient";
import type { PersonSelectAdminData } from "@/lib/person-select/adminData";
import type { PersonSelectAdminDeliveryItem } from "@/lib/person-select/adminPerson";
import { resolveGalleryDeliveryOwner, publicGalleryBrand } from "@/lib/person-select/gallery";
import { galleryAttendeeCsv, parseGalleryRoster, planGalleryAttendees } from "@/lib/person-select/galleryRoster";
import { buildPersonSelectGallerySetup } from "@/lib/person-select/gallerySetup";
import { createRunnerInvocation } from "@/lib/remote-jobs/node/workerRunnerInvocation";
import { normalizePersonSelectRequestPayload } from "@/lib/remote-jobs/personSelectRequestPayload";

const eventId = "f35b1351-084b-4078-a122-02ffcf161111";
const personId = "f35b1351-084b-4078-a122-02ffcf162222";
const draftGallery: PersonSelectAdminData = {
  event: { id: eventId, slug: "infinity", title: "INFINITY", status: "draft", deadline_at: "", categories: [], retouch_options: [], delivery_mode: "gallery" },
  people: [], groups: [],
};

describe("event gallery setup", () => {
  it("tracks the five steps in order and requires the saved visual, date, and place", () => {
    const incomplete = buildPersonSelectGallerySetup({ ...draftGallery, event: {
      ...draftGallery.event, brand_settings: { keyVisualUrl: "https://example.test/cover.jpg", eventDateText: "2026.12.03", placeText: "  " },
    } });
    expect(incomplete.steps.map((step) => step.id)).toEqual(["branding", "attendees", "staff", "photos", "publish"]);
    expect(incomplete.completedCount).toBe(0);
    expect(incomplete.missing).toEqual(["화면 브랜딩", "참석자 명단·PIN", "앨러간 직원 PIN", "사진 올리기"]);
  });

  it("counts uploaded photos once per delivery and completes the final step on publication", () => {
    const photo: PersonSelectAdminDeliveryItem = {
      id: "portrait", display_name: "portrait.jpg", delivery_kind: "portrait", person_id: personId, group_label: null,
      current_version: 1, status: "pending", customer_memo: "", preview_url: "", link_method: null,
    };
    const speaker: PersonSelectAdminDeliveryItem = { ...photo, id: "speaker", delivery_kind: "speaker" };
    const person: PersonSelectAdminData["people"][number] = {
      id: personId, display_name: "김사진", group_label: null, first_seen_at: null, submitted_at: null,
      status_label: "", latest_activity_at: null, image_counts: {}, need_counts: {}, choices: [],
      deliveries: [photo, speaker, { ...photo, id: "review", delivery_kind: null }],
    };
    const data: PersonSelectAdminData = {
      ...draftGallery,
      event: { ...draftGallery.event, staff_pin_configured: true, brand_settings: {
        keyVisualUrl: "https://example.test/cover.jpg", eventDateText: "2026.12.03", placeText: "서울",
      } },
      people: [person, { ...person, id: "co-owner", deliveries: [photo] }], gallerySharedPhotos: [speaker],
    };
    expect(buildPersonSelectGallerySetup(data)).toMatchObject({ completedCount: 4, missing: [],
      attendeeCount: 2, photoCount: 2, photoCounts: { portrait: 1, closeup: 0, speaker: 1, sketch: 0, group: 0 } });
    expect(buildPersonSelectGallerySetup({ ...data, event: { ...data.event, delivery_published_at: "2026-12-03T00:00:00Z" } }).completedCount).toBe(5);
  });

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

  it.each([
    ["attendee", 1, "mine"], ["attendee", 0, "shared"], ["staff", 0, "shared"], ["staff", 3, "shared"],
  ] as const)("opens the right gallery after login for %s with %i personal photos", (role, count, view) => {
    expect(resolveEventGalleryDefaultView(role, count)).toBe(view);
  });

  it("identifies the KakaoTalk webview on Android and iOS", () => {
    expect(isKakaoTalkBrowser("Mozilla/5.0 (Linux; Android 15) KAKAOTALK/25.1.0")).toBe(true);
    expect(isKakaoTalkBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) KakaoTalk/25.1.0")).toBe(true);
    expect(isKakaoTalkBrowser("Mozilla/5.0 (iPhone) Version/18.0 Mobile Safari/604.1")).toBe(false);
  });

  it("uses a single artwork on the landing and PIN screens when a key visual is provided", () => {
    const event = { title: "INFINITY", brand_settings: {
      keyVisualUrl: "https://example.test/key-visual.jpg", logoUrl: "https://example.test/gallery-logo.jpg",
      tagline: "행사 표지 문구", eventDateText: "2026-12-03", placeText: "행사 장소", footerText: "행사 하단 문구",
    } };
    const props = { slug: "infinity", event, published: true };
    const landing = renderToStaticMarkup(createElement(PersonSelectEventGallery, props));
    const login = renderToStaticMarkup(createElement(PersonSelectEventGallery, { ...props, initialView: "login" }));
    expect(landing).toContain('data-key-visual="true"');
    expect(landing).toContain("사진 보러 가기");
    expect(login).toContain("본인 확인");
    for (const page of [landing, login]) {
      expect(page).toContain("key-visual.jpg");
      expect(page).not.toMatch(/gallery-logo\.jpg|행사 표지 문구|2026-12-03|행사 장소|행사 하단 문구/);
      expect(page).toContain("Powered by PhotoClinic");
    }
    const fallbackEvent = { ...event, brand_settings: { ...event.brand_settings, keyVisualUrl: undefined } };
    const fallback = renderToStaticMarkup(createElement(PersonSelectEventGallery, { ...props, event: fallbackEvent }));
    expect(fallback).toContain('data-key-visual="false"');
    for (const copy of ["gallery-logo.jpg", "행사 표지 문구", "2026-12-03", "행사 장소"]) expect(fallback).toContain(copy);
  });

  it("creates a manual migration with legacy defaults and photo-kind ownership constraints", () => {
    const migration = readFileSync(new URL("../supabase/migrations/20261201090000_person_select_event_gallery.sql", import.meta.url), "utf8");
    expect(migration).toMatch(/delivery_mode text not null default 'review'/);
    expect(migration).toMatch(/\('portrait', 'closeup'\) and person_id is not null/);
    expect(migration).toMatch(/\('speaker', 'sketch', 'group'\) and person_id is null/);
    expect(migration.trim()).toMatch(/notify pgrst, 'reload schema';$/);
  });
});

describe("iPhone gallery saving", () => {
  it.each([
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) KAKAOTALK", 5, true],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit Safari", 5, true],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit Safari", 0, false],
    ["Mozilla/5.0 (Linux; Android 16) KAKAOTALK", 5, false],
  ] as const)("detects Apple mobile devices from %s with %d touch points", (userAgent, touchPoints, expected) => {
    expect(isGalleryAppleMobile(userAgent, touchPoints)).toBe(expected);
  });

  it.each([true, false])("prepares an authorized JPEG for user-triggered saving when valid=%s", async (valid) => {
    const photo = { url: "/api/pick/infinity/gallery/files/sample", fileName: "포토존.jpg" };
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const request = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, files: [photo] }))
      .mockResolvedValueOnce(new Response(valid ? bytes : "<html>session error</html>"));
    vi.stubGlobal("fetch", request);
    const onReady = vi.fn<(download: GalleryReadyDownload) => void>();
    try {
      const download = downloadGalleryFiles({
        apiBase: "/api/pick/infinity", target: { deliveryId: "sample" },
        title: "INFINITY", useArchive: false, downloadWatermark: true,
        signal: new AbortController().signal, onProgress: vi.fn(), onReady,
      });
      if (valid) {
        await download;
        expect(onReady).toHaveBeenCalledTimes(1);
        expect(onReady.mock.calls[0][0].file).toMatchObject({ name: photo.fileName, type: "image/jpeg", size: bytes.length });
        expect(new Uint8Array(await onReady.mock.calls[0][0].file!.arrayBuffer())).toEqual(bytes);
      } else {
        await expect(download).rejects.toThrow("JPG 사진을 받지 못했습니다");
        expect(onReady).not.toHaveBeenCalled();
      }
      expect(request).toHaveBeenNthCalledWith(2, photo.url, expect.objectContaining({ cache: "no-store" }));
    } finally {
      for (const [{ url }] of onReady.mock.calls) URL.revokeObjectURL(url);
      vi.unstubAllGlobals();
    }
  });
});
