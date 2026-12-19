import { describe, expect, it } from "vitest";

import type { PersonSelectAdminData } from "@/lib/person-select/adminData";
import { listIndividualRawChoices, resolvePersonSelectAdminRawMatchModel } from "@/lib/person-select/rawMatchAdmin";

function sharedData(rating: number | null, colorLabel: number | null = null) {
  return {
    people: [],
    shared: {
      images: [{ id: "image-1", original_file_name: "A.JPG", relative_path: "C1/A.JPG" }],
      reviewers: [{
        id: "reviewer-1",
        display_name: "검토자",
        active: true,
        selection: {
          submitted_at: "2026-11-13T00:00:00.000Z",
          items: [{ image_id: "image-1", customer_rating: rating, customer_color_label: colorLabel }],
        },
        draft: null,
      }],
    },
  } as unknown as PersonSelectAdminData;
}

function personalData() {
  return {
    people: Array.from({ length: 4 }, (_, index) => ({
      id: `p-${index}`,
      display_name: `고객 ${index + 1}`,
      submitted_at: index < 3 ? "2026-11-13T00:00:00.000Z" : null,
      choices: Array.from({ length: 3 }, (_, n) => ({
        image_id: `image-${index}-${n}`,
        person_select_images: {
          original_file_name: `A${n}.JPG`,
          source_rel_path: `${index}/A${n}.JPG`,
          thumb_url: "",
        },
      })),
    })),
  } as unknown as PersonSelectAdminData;
}

function individualPreview(data: PersonSelectAdminData, source: "current" | "submitted") {
  return resolvePersonSelectAdminRawMatchModel({ data, isShared: false, source, reviewerScope: "all" }).preview;
}

describe("individual project RAW confirmation", () => {
  it("shows the whole project, including the draft only on request", () => {
    const data = personalData();
    const submitted = individualPreview(data, "submitted");
    expect(submitted.targets).toHaveLength(9);
    expect(submitted.customerScope).toMatchObject({ customerCount: 3, draftCount: 3 });
    expect(submitted.customerScope?.rows.map(({ count }) => count)).toEqual([3, 3, 3, 0]);
    expect(submitted.customerScope?.rows[3]).toMatchObject({ name: "고객 4", excluded: 3, submitted: false });
    const current = individualPreview(data, "current");
    expect(current.targets).toHaveLength(12);
    expect(current.customerScope).toMatchObject({ customerCount: 4, draftCount: 3 });
    expect(current.customerScope?.rows.map(({ count }) => count)).toEqual([3, 3, 3, 3]);
    expect(current.customerScope?.rows[3].excluded).toBe(0);
    data.people[3].submitted_at = "2026-11-13T00:05:00.000Z";
    expect(individualPreview(data, "submitted").customerScope).toMatchObject({ customerCount: 4, draftCount: 0 });
    expect(individualPreview(data, "submitted").targets).toHaveLength(12);
  });

  it("uses unique linked image IDs and the same first eligible owner as the worker in each scope", () => {
    const data = personalData();
    const [first, second, third, draft] = data.people;
    draft.choices[0] = first.choices[0];
    second.choices[1].person_select_images = null;
    third.choices[0].image_id = "";
    data.people = [draft, first, second, third];
    for (const source of ["current", "submitted"] as const) {
      const preview = individualPreview(data, source);
      const choices = listIndividualRawChoices(data.people, source);
      expect(choices.map(({ person, choice }) => [person.id, choice.image_id]))
        .toEqual(preview.targets.map(({ ownerId, id }) => [ownerId, id]));
      expect(preview.customerScope?.rows.reduce((sum, row) => sum + row.count, 0)).toBe(preview.targets.length);
      expect(preview.customerScope?.draftCount).toBe(2);
    }
    expect(listIndividualRawChoices(data.people)).toHaveLength(9);
    expect(individualPreview(data, "submitted").customerScope?.rows[0].excluded).toBe(2);
  });
});

describe("person select admin RAW match model", () => {
  it("maps a legacy shared selection without a rating to Adobe Bridge five stars", () => {
    const model = resolvePersonSelectAdminRawMatchModel({
      data: sharedData(null),
      isShared: true,
      source: "submitted",
      reviewerScope: "all",
    });

    expect(model.preview.customerScope).toBeNull();
    expect(model.preview.targets).toHaveLength(1);
    expect(model.preview.targets[0].customerRating).toBe(5);
  });

  it("preserves an explicit customer rating and does not invent a rating for color-only selection", () => {
    const rated = resolvePersonSelectAdminRawMatchModel({
      data: sharedData(3),
      isShared: true,
      source: "submitted",
      reviewerScope: "all",
    });
    const colorOnly = resolvePersonSelectAdminRawMatchModel({
      data: sharedData(null, 6),
      isShared: true,
      source: "submitted",
      reviewerScope: "all",
    });

    expect(rated.preview.targets[0].customerRating).toBe(3);
    expect(colorOnly.preview.targets[0]).toMatchObject({ customerRating: null, customerColorLabel: 6 });
  });
});
