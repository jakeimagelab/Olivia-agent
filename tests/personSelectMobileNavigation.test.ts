import { describe, expect, it } from "vitest";
import { mobilePhotoStep, mobilePhotoTotal } from "@/components/person-select/mobilePhotoNavigation";

describe("customer mobile photo navigation", () => {
  const manifest = {
    totalCount: 517, rootPhotoCount: 3,
    folders: [{ name: "개인", path: "고객/개인", parentPath: "고객", depth: 1, directCount: 175, totalCount: 200, representativeImageId: null }],
  };
  it("keeps the current folder's real count across all pages", () => {
    for (const loaded of [72, 144, 175]) {
      expect(mobilePhotoTotal(loaded, 517, { current: "고객/개인", manifest })).toBe(175);
    }
    expect(mobilePhotoTotal(3, 517, { current: "", manifest })).toBe(3);
    expect(mobilePhotoTotal(72, 517, { current: undefined, manifest })).toBe(517);
    expect(mobilePhotoTotal(72, 175, null)).toBe(175);
    expect(mobilePhotoTotal(176, 517, { current: "고객/개인", manifest })).toBe(176);
  });
  it("requires a deliberate horizontal swipe in either direction", () => {
    expect(mobilePhotoStep(-73, 2)).toBe(1);
    expect(mobilePhotoStep(75, -4)).toBe(-1);
    expect(mobilePhotoStep(18, 3)).toBe(0);
    expect(mobilePhotoStep(-72, 60)).toBe(0);
    expect(mobilePhotoStep(0, 250)).toBe(0);
  });
});
