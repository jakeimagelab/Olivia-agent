import { describe, expect, it } from "vitest";
import { personSelectFeedbackPath, personSelectProgress } from "@/components/person-select/personSelectProgress";
import type { PersonSelectCategoryData, PersonSelectMeData } from "@/components/person-select/personSelectPublicModel";

function category(key: string, need: number, saved = 0, max = need): PersonSelectCategoryData {
  return {
    key, label: key, pick: need, need, max, image_count: 517,
    choices: Array.from({ length: saved }, (_, index) => ({
      id: `choice-${key}-${index}`,
      image_id: `${key}-${index}`,
      original_file_name: `IMG_${index}.jpg`,
      thumb_url: null, retouch_keys: [], memo: "", updated_at: "2026-12-18T00:00:00Z",
    })),
  };
}

function project(...categories: PersonSelectCategoryData[]): PersonSelectMeData {
  return {
    event: {
      title: "사진 선택", slug: "demo", status: "open", deadline_at: "2027-01-31T00:00:00Z",
      locked: false, retouch_options: [], memo_max: 200,
    },
    person: { display_name: "테스트", group_label: null, submitted_at: null },
    categories,
  };
}

describe("individual photo selection before feedback", () => {
  it("counts live picks across folders once and advances only on the fourth pick", () => {
    const me = project(category("photo", 4, 2));
    for (const selected of [0, 1, 2, 3]) {
      expect(personSelectProgress(me, "photo", selected)).toMatchObject({
        selected, ready: false, autoAdvance: false, canContinue: false,
      });
    }
    expect(personSelectProgress(me, "photo", 4)).toMatchObject({
      selected: 4, ready: true, autoAdvance: true, canContinue: true,
    });
    expect(personSelectProgress(me).selected).toBe(2);
  });

  it("moves to the next required category before allowing feedback for all categories", () => {
    const me = project(category("profile", 2, 1), category("group", 1));
    const next = personSelectProgress(me, "profile", 2);
    expect(next).toMatchObject({ selected: 2, ready: false, autoAdvance: false, canContinue: true });
    expect(next.missing?.key).toBe("group");
    const saved = project(category("profile", 2, 2), category("group", 1));
    expect(personSelectProgress(saved, "group", 1)).toMatchObject({
      selected: 3, ready: true, autoAdvance: true, canContinue: true,
    });
  });

  it("skips empty and unassigned categories but requires an assigned homeroom", () => {
    const me = project(category("profile", 1, 1), category("homeroom", 1), { ...category("empty", 1), image_count: 0 });
    const initial = personSelectProgress(me);
    expect(initial.visible.map((item) => item.key)).toEqual(["profile"]);
    expect(initial.ready).toBe(true);
    me.person.group_label = "1반";
    expect(personSelectProgress(me).missing?.key).toBe("homeroom");
  });

  it.each([1, 2, 5])("waits for explicit completion with %i picks when extras are allowed", (selected) => {
    expect(personSelectProgress(project(category("photo", 1, 0, 5)), "photo", selected))
      .toMatchObject({ selected, ready: true, autoAdvance: false, canContinue: true });
  });

  it("allows optional categories to be skipped or included without navigating away", () => {
    const me = project(category("profile", 1, 1), category("optional", 0, 0, 2));
    expect(personSelectProgress(me, "profile")).toMatchObject({ ready: true, selected: 1, autoAdvance: false });
    expect(personSelectProgress(me, "optional", 1)).toMatchObject({ ready: true, selected: 2, autoAdvance: false });
  });

  it("does not allow an empty selection or more than the maximum", () => {
    expect(personSelectProgress(project()).ready).toBe(false);
    expect(personSelectProgress(project(category("other", 0, 0, 2)), "other", 0))
      .toMatchObject({ ready: false, autoAdvance: false, canContinue: false });
    expect(personSelectProgress(project(category("photo", 4)), "photo", 5))
      .toMatchObject({ ready: false, autoAdvance: false, canContinue: false });
  });

  it("encodes the category key as one feedback route segment", () => {
    expect(personSelectFeedbackPath("demo", "first/second")).toBe("/pick/demo/c/first%2Fsecond/feedback");
  });
});
