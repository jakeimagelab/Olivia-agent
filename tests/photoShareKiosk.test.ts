import ExcelJS from "exceljs";
import { NextRequest, NextResponse } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isKioskAdmin, setKioskAdminSession } from "@/lib/photo-share/kiosk/adminSession";
import { buildKioskRequestsWorkbook } from "@/lib/photo-share/kiosk/excel";
import { kioskRequestSchema, kioskUploadData } from "@/lib/photo-share/kiosk/validation";

const url = "https://example.test/api/photo-share/kiosk";

afterEach(() => vi.unstubAllEnvs());

describe("photo-sharing kiosk", () => {
  it("requires a signed cookie for private contact data", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
    vi.stubEnv("ADMIN_PASSWORD", "test-password");
    const request = (cookie: string) => new NextRequest(url, { headers: { cookie } });
    expect(isKioskAdmin(request("pc_admin_session=active"))).toBe(false);

    const response = new NextResponse();
    setKioskAdminSession(response, true);
    const cookie = response.cookies.get("pc_kiosk_admin")!;
    expect(cookie.httpOnly).toBe(true);
    expect(cookie.path).toBe("/api/photo-share/kiosk");
    expect(isKioskAdmin(request(cookie.name + "=" + cookie.value))).toBe(true);
    expect(isKioskAdmin(request(cookie.name + "=" + cookie.value.replace(/.$/, (last) => last === "b" ? "c" : "b")))).toBe(false);

    vi.stubEnv("ADMIN_PASSWORD", "test-password-changed");
    expect(isKioskAdmin(request(cookie.name + "=" + cookie.value))).toBe(false);
    setKioskAdminSession(response, false);
    expect(response.cookies.get("pc_kiosk_admin")?.maxAge).toBe(0);
  });

  it("preserves uploaded original filenames and rejects directory paths", () => {
    const form = new FormData();
    form.set("file_name", "R5K02877-EVT.jpg");
    form.set("ocr_text", "IHCF\n김 진원");
    form.set("matched_name", "null");
    form.set("match_status", "확인필요");
    expect(kioskUploadData(form)).toEqual({
      file_name: "R5K02877-EVT.jpg",
      ocr_text: "IHCF\n김 진원",
      matched_name: null,
      match_status: "확인필요",
    });
    form.set("file_name", "../R5K02877-EVT.jpg");
    expect(() => kioskUploadData(form)).toThrow();
  });

  it("validates the email and exact photo list on a request", () => {
    const photoId = "d367fef5-121d-4695-a4fe-28aa46385461";
    const request = {
      requestId: "ca7bdb26-c31c-4809-a173-d3302c239981",
      name: "김진원", phone: "010-0000-0000", email: "example@example.test", photoIds: [photoId],
    };
    expect(kioskRequestSchema.parse(request).photoIds).toEqual([photoId]);
    expect(kioskRequestSchema.safeParse({ ...request, email: "example@" }).success).toBe(false);
    expect(kioskRequestSchema.safeParse({ ...request, photoIds: [] }).success).toBe(false);
    expect(kioskRequestSchema.safeParse({ ...request, photoIds: [photoId, photoId] }).success).toBe(false);
  });

  it("exports one row per photo using the filename captured at submission", async () => {
    const id = "ca7bdb26-c31c-4809-a173-d3302c239981";
    const bytes = await buildKioskRequestsWorkbook([{
      id, name: "김진원", organization: "=확인", phone: "010-0000-0000", email: "example@example.test",
      created_at: "2026-12-14T03:05:06Z", sent_at: null,
      items: [
        { photo_id: "p1", file_name: "R5K02877-EVT.jpg", position: 1 },
        { photo_id: "p2", file_name: "R5K02878-EVT.jpg", position: 2 },
      ],
    }]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes.buffer);
    const sheet = workbook.getWorksheet("메일요청")!;
    expect(sheet.rowCount).toBe(3);
    expect(sheet.getRow(1).values).toEqual([undefined, "파일명", "성함", "소속", "연락처", "메일주소", "요청시각", "요청ID"]);
    expect(sheet.getRow(2).values).toEqual([undefined, "R5K02877-EVT.jpg", "김진원", "=확인", "010-0000-0000", "example@example.test", "2026-12-14 12:05:06", id]);
    expect(sheet.getRow(3).getCell(1).value).toBe("R5K02878-EVT.jpg");
    expect(sheet.getRow(3).getCell(7).value).toBe(id);
  });
});
