import type { PersonSelectAdminData } from "@/lib/person-select/adminData";
import type { PersonSelectAdminChoice, PersonSelectAdminPerson } from "@/lib/person-select/adminPerson";
import {
  resolveIndividualRawMatchTargets,
  resolveSharedRawMatchTargets,
  type PersonSelectRawMatchSource,
  type PersonSelectRawMatchTargetResult,
} from "@/lib/person-select/rawMatch";

type LinkedChoice = PersonSelectAdminChoice & {
  person_select_images: NonNullable<PersonSelectAdminChoice["person_select_images"]>;
};

function hasRawImage(choice: PersonSelectAdminChoice): choice is LinkedChoice {
  return Boolean(choice.image_id && choice.person_select_images);
}

export function listIndividualRawChoices(
  people: readonly PersonSelectAdminPerson[],
  source: PersonSelectRawMatchSource = "current",
) {
  const seen = new Set<string>();
  const choices: { person: PersonSelectAdminPerson; choice: LinkedChoice }[] = [];
  for (const person of people) {
    if (source === "submitted" && !person.submitted_at) continue;
    for (const choice of person.choices) {
      if (!hasRawImage(choice) || seen.has(choice.image_id)) continue;
      seen.add(choice.image_id);
      choices.push({ person, choice });
    }
  }
  return choices;
}

function individualRawScope(
  people: readonly PersonSelectAdminPerson[],
  source: PersonSelectRawMatchSource,
  submitted: PersonSelectRawMatchTargetResult,
  current: PersonSelectRawMatchTargetResult,
) {
  // Count each image under the same owner as the worker, even if two people chose it.
  const targets = source === "submitted" ? submitted.targets : current.targets;
  const counts = new Map<string, number>();
  for (const { ownerId } of targets) counts.set(ownerId, (counts.get(ownerId) ?? 0) + 1);
  const excluded = new Map<string, number>();
  if (source === "submitted") {
    const submittedIds = new Set(submitted.targets.map(({ id }) => id));
    for (const { id, ownerId } of current.targets) {
      if (!submittedIds.has(id)) excluded.set(ownerId, (excluded.get(ownerId) ?? 0) + 1);
    }
  }
  return {
    customerCount: counts.size,
    draftCount: current.currentUnsubmittedCount,
    rows: people.map((person) => ({
      id: person.id,
      name: person.display_name,
      submitted: Boolean(person.submitted_at),
      count: counts.get(person.id) ?? 0,
      excluded: excluded.get(person.id) ?? 0,
    })),
  };
}

export type IndividualRawScope = ReturnType<typeof individualRawScope>;

export function resolvePersonSelectAdminRawMatchModel({
  data,
  isShared,
  source,
  reviewerScope,
}: {
  data: PersonSelectAdminData | null;
  isShared: boolean;
  source: PersonSelectRawMatchSource;
  reviewerScope: string;
}) {
  const sharedReviewers = data?.shared?.reviewers ?? [];
  const sharedImageById = new Map((data?.shared?.images ?? []).map((image) => [image.id, {
    id: image.id,
    originalFileName: image.original_file_name,
    sourceRelPath: image.relative_path ?? image.original_file_name,
  }]));
  const sharedSubmittedByReviewer = new Map(sharedReviewers.map((reviewer) => [
    reviewer.id,
    (reviewer.selection?.items ?? []).flatMap((item) => {
      const image = sharedImageById.get(item.image_id);
      return image ? [{
        ...image,
        customerRating: item.customer_rating ?? null,
        customerColorLabel: item.customer_color_label ?? null,
        markSavedAt: reviewer.selection?.submitted_at ?? null,
      }] : [];
    }),
  ]));
  const sharedDraftByReviewer = new Map(sharedReviewers.flatMap((reviewer) => reviewer.draft ? [[
    reviewer.id,
    reviewer.draft.selectedImageIds.flatMap((imageId) => {
      const image = sharedImageById.get(imageId);
      return image ? [{
        ...image,
        customerRating: reviewer.draft?.ratings?.[imageId] ?? null,
        customerColorLabel: reviewer.draft?.colorLabels?.[imageId] ?? null,
        markSavedAt: reviewer.draft?.updated_at ?? null,
      }] : [];
    }),
  ] as const] : []));
  const sharedRawInput = {
    reviewers: sharedReviewers.map((reviewer) => ({
      id: reviewer.id,
      displayName: reviewer.display_name,
      active: reviewer.active,
    })),
    reviewerIds: reviewerScope === "all" ? undefined : [reviewerScope],
    submittedByReviewer: sharedSubmittedByReviewer,
    draftByReviewer: sharedDraftByReviewer,
  };
  const individualRawInput = {
    people: (data?.people ?? []).map((person) => ({
      id: person.id,
      displayName: person.display_name,
      submittedAt: person.submitted_at,
    })),
    choices: (data?.people ?? []).flatMap((person) => person.choices.filter(hasRawImage).map((choice) => ({
      personId: person.id,
      image: {
        id: choice.image_id,
        originalFileName: choice.person_select_images.original_file_name,
        sourceRelPath: choice.person_select_images.source_rel_path,
      },
    }))),
  };
  const resolveForSource = (targetSource: PersonSelectRawMatchSource, allReviewers = false) => isShared
    ? resolveSharedRawMatchTargets({
        source: targetSource,
        ...sharedRawInput,
        reviewerIds: allReviewers ? undefined : sharedRawInput.reviewerIds,
      })
    : resolveIndividualRawMatchTargets({ source: targetSource, ...individualRawInput });
  const submittedAll = resolveForSource("submitted", true);
  const currentAll = resolveForSource("current", true);

  return {
    preview: {
      ...(isShared ? resolveForSource(source) : source === "submitted" ? submittedAll : currentAll),
      customerScope: isShared ? null : individualRawScope(data?.people ?? [], source, submittedAll, currentAll),
    },
    submittedAll,
    currentAll,
    hasSelection: submittedAll.targets.length > 0 || currentAll.targets.length > 0,
  };
}
