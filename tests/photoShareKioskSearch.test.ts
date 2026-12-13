import { describe, expect, it } from "vitest";
import { searchKioskPhotos, type KioskSearchPhoto } from "@/lib/photo-share/kiosk/search";

function photo(fileName: string, overrides: Partial<KioskSearchPhoto> = {}): KioskSearchPhoto {
  return {
    id: fileName,
    asset_id: "fixture-asset",
    file_name: fileName,
    created_at: "2026-12-14T01:00:00+09:00",
    ocr_text: "",
    matched_name: null,
    ...overrides,
  };
}

describe("kiosk photo search", () => {
  it("ranks an exact filename prefix above matched name, OCR inclusion, and OCR edit distance", () => {
    const exact = photo("이재욱_R5K02598-EVT.jpg", { created_at: "2026-12-13T15:00:00Z" });
    const matched = photo("R5K02599-EVT.jpg", { matched_name: "이 재욱", ocr_text: "이재욱" });
    const included = photo("R5K02600-EVT.jpg", { ocr_text: "이재\n욱 참석자" });
    const fuzzy = photo("R5K02601-EVT.jpg", { ocr_text: "이 재우크\n이재웅" });
    const newestExact = photo("박테스트_이재욱_DSC_02602-EVT.JPG");
    expect(searchKioskPhotos([matched, included, fuzzy, exact, newestExact], " 이 재욱 ".normalize("NFD")))
      .toEqual([newestExact, exact, matched, included, fuzzy].map(({ id, file_name, asset_id }) => ({ id, file_name, asset_id })));
  });

  it("finds every exact prefix name but never treats a prefix substring as a match", () => {
    const group = photo("김흥구_기라성_R5K03379-EVT.jpg");
    const falseMatch = photo("김흥구님_R5K03380-EVT.jpg");
    const unknown = photo("김흥구_카메라번호없음-EVT.jpg");
    expect(searchKioskPhotos([group, falseMatch, unknown], "김흥구").map(({ id }) => id)).toEqual([group.id]);
    expect(searchKioskPhotos([group], "기라성").map(({ id }) => id)).toEqual([group.id]);
    expect(searchKioskPhotos([group], "흥구")).toEqual([]);
  });

  it("matches one OCR substitution, insertion or deletion for a name of three characters or more", () => {
    const substitution = photo("DSC1-EVT.jpg", { ocr_text: "김충구\n천대제철" });
    const deletion = photo("DSC2-EVT.jpg", { ocr_text: "김구 천대제철" });
    const insertion = photo("DSC3-EVT.jpg", { ocr_text: "김홍흥구" });
    const twoEdits = photo("DSC4-EVT.jpg", { ocr_text: "강충구" });
    expect(searchKioskPhotos([substitution, deletion, insertion, twoEdits], "김흥구").map(({ id }) => id))
      .toEqual([substitution.id, deletion.id, insertion.id]);
    expect(searchKioskPhotos([substitution], "김흥")).toEqual([]);
    expect(searchKioskPhotos([substitution], " \t ")).toEqual([]);
  });
});
