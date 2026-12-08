import { describe, expect, it, vi } from "vitest";
import { CONTI_PROFILE_OUTFITS, contiIntakeSchema, EYE_CATEGORIES, inferContiDoctorSurgeries } from "@/lib/conti/homepageInput";
import { generateContiIntakeDraft } from "@/lib/conti/intakeDraft";
import { buildCodeSceneTemplates } from "@/lib/conti/departmentTaxonomy";
import { defaultContiShootDay, formatShootDay, parseExcelShootDay } from "@/lib/conti/shootDays";
import { deriveContiSchedule } from "@/lib/conti/deriveSchedule";
import { createDefaultContiStudioState } from "@/lib/conti/studioState";
import { contiHomepageMenu, extractContiHomepage } from "@/lib/conti/readHomepage";
import { automaticContiShotType, contiShootTypesForScenes } from "@/lib/conti/shotType";

const specialty = "ophthalmology";
const doctors = ["의료진 가", "의료진 나", "의료진 다", "의료진 라"].map((name, index) => ({
  id: String(index), name, field: "백내장·망막", surgeries: ["cataract", "retina"], note: "", day: null,
}));
const profile = {
  hospitalName: "검증 안과", specialty: "안과",
  doctors: doctors.map(({ name, field }) => ({ name, field })),
  equipment: [{ name: "VisuMax", purpose: "스마일라식" }],
  spaces: [{ floor: "3층", name: "검안실" }, { floor: "4층", name: "수술센터" }],
  treatments: EYE_CATEGORIES.map(({ label: category }) => ({ category, menu: category })), slogans: [],
};

describe("홈페이지 콘티 생성", () => {
  it("진료 분야별 장면, 인증된 장비·층, 선택한 직원, 복장과 의료진 시간만 반영한다", () => {
    const intake = contiIntakeSchema.parse({
      sourceInfo: { ...profile, url: "https://example.org/" },
      selectedTreatments: profile.treatments.map(({ category }) => category),
      shootDays: [{ label: "2026-12-16", place: "압구정 스튜디오" }, { label: "2026.12.30", place: "병원" }],
      staff: ["검안사"], profileOutfits: [CONTI_PROFILE_OUTFITS[0]],
    });
    const draft = generateContiIntakeDraft({
      specialty, doctorCount: 4, doctors,
      staffFlags: { jikwon: false, siljang: false, other: false },
      harmony: false, personalOptions: { makeup: true, profile: true }, checked: {}, extraItems: [],
    }, { templates: buildCodeSceneTemplates(specialty), hospitalSpaces: [], hospitalStaff: [] }, intake);
    expect(draft.scenes.slice(0, 3).map(({ name }) => name)).toEqual(["단체사진", "단체 하모니컷", "인포데스크 하모니컷"]);
    expect(draft.scenes.slice(0, 3).map(({ fieldSources }) => fieldSources.origin)).toEqual(["fixed", "fixed", "fixed"]);
    const profileScene = draft.scenes.find((scene) => scene.name.includes("프로필"))!;
    expect(profileScene.minutes).toBe(60);
    expect(profileScene.description).toContain(CONTI_PROFILE_OUTFITS[0]);
    expect(profileScene.preparationText).toContain(CONTI_PROFILE_OUTFITS[0]);
    expect(defaultContiShootDay(intake.shootDays, profileScene)?.place).toBe("압구정 스튜디오");
    const homepageScenes = draft.scenes.filter((scene) => scene.fieldSources.origin === "homepage");
    expect(homepageScenes).toHaveLength(5);
    expect(homepageScenes[0].description).toContain("VisuMax");
    expect(homepageScenes[0].description).toContain("→ 홈페이지: 시력교정");
    expect(homepageScenes[0].spaceText).toBe("4층 수술센터");
    expect(homepageScenes[2].spaceText).toBe("3층 검안실");
    expect(homepageScenes[2].peopleText).toContain("검안사");
    expect(draft.scenes.map((scene) => scene.peopleText).join(" ")).not.toMatch(/간호사|인포 직원|상담실장/);
    expect(inferContiDoctorSurgeries(specialty, "시력교정 · 백내장 · 망막")).toEqual(["lasik", "cataract", "retina"]);

    const segments = intake.shootDays.map((day, index) => ({ id: day.place, label: formatShootDay(day), date: day.date ?? undefined, startTime: "09:00", endTime: "18:00", sort: index }));
    const schedule = deriveContiSchedule(draft.scenes.map((scene) => ({
      ...scene, repeat_scope: scene.repeatScope, field_sources: scene.fieldSources,
      shoot_day_id: defaultContiShootDay(intake.shootDays, scene)?.place,
    })), { doctors, studioState: { ...createDefaultContiStudioState(), scheduleSegments: segments } });
    const studioRows = schedule.filter((row) => row.segmentId === "압구정 스튜디오");
    expect(studioRows).toHaveLength(4);
    expect(studioRows.flatMap((row) => row.steps ?? []).filter((step) => step.name.includes("프로필")).map((step) => step.minutes)).toEqual([15, 15, 15, 15]);
  });

  it("촬영일의 원문과 선택한 장소를 보존한다", () => {
    expect(parseExcelShootDay("2026.12.30 병원 촬영")).toEqual({ label: "2026.12.30 병원 촬영", date: "2026-12-30", place: "병원 촬영" });
    expect(formatShootDay(parseExcelShootDay("2026.12.30 병원 촬영"))).toBe("2026.12.30 병원 촬영");
    expect(contiIntakeSchema.parse({ shootDays: [{ label: "3월 이전 후", place: "병원" }] }).shootDays[0]).toMatchObject({ label: "3월 이전 후", date: null });
    expect(automaticContiShotType({ name: "장면", groupName: "단체" })).toBe("group");
    expect(contiShootTypesForScenes(["scene"], [{ name: "의료진 프로필", group_id: "g" }, { name: "하모니컷", group_id: null }], [])).toMatchObject({ shootTypes: ["scene", "profile", "group"] });
  });

  it("의료진·시설 메뉴와 큰 진료항목을 고르고 붙여넣기에도 같은 Hermes 추출을 사용한다", async () => {
    const links = contiHomepageMenu('<nav><a href="/team">의료진소개</a><a href="/tour">둘러보기</a><a href="/retina">망막·녹내장</a><a href="/glaucoma">녹내장</a><a href="https://example.net/gear">장비소개</a></nav>', new URL("https://example.org/"));
    expect(links.map(({ label }) => label)).toEqual(["의료진소개", "둘러보기", "망막·녹내장"]);
    vi.stubEnv("HERMES_BASE_URL", "https://hermes.example.test");
    vi.stubEnv("HERMES_API_SECRET", "test-only");
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      content: JSON.stringify({ ...profile, treatments: [...profile.treatments, { category: "당뇨망막병증" }] }),
    })));
    try {
      const result = await extractContiHomepage({ text: "붙여넣은 병원 소개" });
      expect(result.doctors).toHaveLength(4);
      expect(result.treatments).toHaveLength(5);
      expect(request.mock.calls[0]?.[0]).toBe("https://hermes.example.test/olivia/quote-reader");
      expect(request.mock.calls[0]?.[1]?.body).toContain("붙여넣은 병원 소개");
    } finally { request.mockRestore(); vi.unstubAllEnvs(); }
  });
});
