import {
  isCustomerColorLabel,
  isCustomerRating,
  normalizeCustomerColorLabel,
  normalizeCustomerRating,
  type CustomerColorLabel,
  type CustomerRating,
} from "./customerSelection";
import type { PersonSelectAdminData, PersonSelectAdminImage, PersonSelectSharedSelectionItem } from "./adminData";
import type { PersonSelectAdminChoice } from "./adminPerson";

/** 한 번에 저장하는 사진 수. 화면은 더 많이 고쳐도 이만큼씩 나눠 보낸다. */
export const PERSON_SELECT_ADMIN_MARK_LIMIT = 200;

/** 둘 다 비어 있으면 고르지 않은 사진이다. */
export type AdminMark = { rating: CustomerRating | null; colorLabel: CustomerColorLabel | null };
export type AdminMarkCommand =
  | { kind: "rating"; rating: 0 | CustomerRating }
  | { kind: "color"; label: CustomerColorLabel | null }
  | { kind: "remove" };
export type AdminMarkInput = AdminMark & {
  /** 개인별 프로젝트는 고객, 공용 프로젝트는 검토자. */
  ownerId: string;
  imageId: string;
  /** 뺐다가 다시 고른 사진에 되돌려 줄 고객 요청. */
  memo?: string;
  retouchKeys?: string[];
};
export type AdminMarkEdit = AdminMarkInput & { image: PersonSelectAdminImage };

type StoredMarks = { customer_rating?: number | null; customer_color_label?: number | null };

export const EMPTY_ADMIN_MARK: AdminMark = { rating: null, colorLabel: null };

export const isAdminMarkSelected = (mark: AdminMark) => mark.rating !== null || mark.colorLabel !== null;
export const adminMarkKey = (mark: Pick<AdminMarkInput, "ownerId" | "imageId">) => `${mark.ownerId}:${mark.imageId}`;

/** 별점도 컬러도 없이 저장된 선택은 Bridge의 확정 셀렉처럼 ★5로 읽는다. */
export function adminMarkOf(choice: StoredMarks): AdminMark {
  const colorLabel = normalizeCustomerColorLabel(choice.customer_color_label);
  return { rating: normalizeCustomerRating(choice.customer_rating) ?? (colorLabel === null ? 5 : null), colorLabel };
}

/** Bridge와 같다: 0은 별점만 지우고, 모두 같은 컬러면 다시 눌러 지운다. */
export function nextAdminMarks(current: readonly AdminMark[], command: AdminMarkCommand): AdminMark[] {
  if (command.kind === "remove") return current.map(() => EMPTY_ADMIN_MARK);
  if (command.kind === "rating") {
    return current.map(({ colorLabel }) => ({ rating: command.rating || null, colorLabel }));
  }
  const clear = command.label === null || current.every((mark) => mark.colorLabel === command.label);
  return current.map(({ rating }) => ({ rating, colorLabel: clear ? null : command.label }));
}

export function parseAdminMarks(value: unknown): AdminMarkInput[] | null {
  if (!Array.isArray(value) || !value.length || value.length > PERSON_SELECT_ADMIN_MARK_LIMIT) return null;
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
  const marks = new Map<string, AdminMarkInput>();
  for (const item of value as Array<Record<string, unknown> | null>) {
    if (!item || typeof item.ownerId !== "string" || typeof item.imageId !== "string"
      || !uuid.test(item.ownerId) || !uuid.test(item.imageId)
      || !(item.rating === null || isCustomerRating(item.rating))
      || !(item.colorLabel === null || isCustomerColorLabel(item.colorLabel))
      || !(item.memo === undefined || typeof item.memo === "string" && item.memo.length <= 2_000)
      || !(item.retouchKeys === undefined || Array.isArray(item.retouchKeys)
        && item.retouchKeys.length <= 50 && item.retouchKeys.every((key) => typeof key === "string"))) return null;
    const mark: AdminMarkInput = {
      ownerId: item.ownerId, imageId: item.imageId, rating: item.rating, colorLabel: item.colorLabel,
      ...(item.memo === undefined ? {} : { memo: item.memo as string }),
      ...(item.retouchKeys === undefined ? {} : { retouchKeys: item.retouchKeys as string[] }),
    };
    marks.set(adminMarkKey(mark), mark);
  }
  return [...marks.values()];
}

/** 순서를 지키며 고친 사진만 바꾸고, 새로 고른 사진은 뒤에 붙인다. */
export function applyMarksToItems<T extends { image_id: string }>(
  items: readonly T[],
  marks: ReadonlyMap<string, AdminMarkInput>,
  create: (mark: AdminMarkInput) => T,
): Array<T & StoredMarks> {
  const present = new Set(items.map((item) => item.image_id));
  return [
    ...items.flatMap((item) => {
      const mark = marks.get(item.image_id);
      if (!mark) return [item];
      return isAdminMarkSelected(mark) ? [{ ...item, customer_rating: mark.rating, customer_color_label: mark.colorLabel }] : [];
    }),
    ...[...marks.values()].filter((mark) => !present.has(mark.imageId) && isAdminMarkSelected(mark)).map((mark) => ({
      ...create(mark), customer_rating: mark.rating, customer_color_label: mark.colorLabel,
    })),
  ];
}

const linkedImage = (image: PersonSelectAdminImage) => ({
  original_file_name: image.original_file_name, source_rel_path: image.source_rel_path, thumb_url: "",
});

export const isPendingAdminChoice = (choice: Pick<PersonSelectAdminChoice, "id">) => choice.id.startsWith("pending:");

/** 저장이 끝나기 전에도 화면과 RAW 매칭 대상이 방금 고친 상태를 보게 한다. */
export function overlayAdminMarkEdits(data: PersonSelectAdminData, edits: readonly AdminMarkEdit[]): PersonSelectAdminData {
  if (!edits.length) return data;
  const byOwner = new Map<string, Map<string, AdminMarkEdit>>();
  for (const edit of edits) {
    const marks = byOwner.get(edit.ownerId) ?? new Map<string, AdminMarkEdit>();
    marks.set(edit.imageId, edit);
    byOwner.set(edit.ownerId, marks);
  }
  const imageOf = (mark: AdminMarkInput) => (mark as AdminMarkEdit).image;
  const sharedItem = (mark: AdminMarkInput): PersonSelectSharedSelectionItem => ({
    image_id: mark.imageId, customer_rating: null, memo: mark.memo ?? "", image: linkedImage(imageOf(mark)),
  });
  return {
    ...data,
    people: data.people.map((person) => {
      const marks = byOwner.get(person.id);
      return marks ? {
        ...person,
        choices: applyMarksToItems(person.choices, marks, (mark): PersonSelectAdminChoice => ({
          id: `pending:${mark.imageId}`, image_id: mark.imageId, category_key: imageOf(mark).category_key,
          retouch_keys: mark.retouchKeys ?? [], memo: mark.memo ?? "", updated_at: "",
          person_select_images: linkedImage(imageOf(mark)),
        })),
      } : person;
    }),
    ...(data.shared ? { shared: {
      ...data.shared,
      reviewers: data.shared.reviewers.map((reviewer) => {
        const marks = byOwner.get(reviewer.id);
        if (!marks) return reviewer;
        const draftItems = applyMarksToItems(reviewer.draft?.items ?? reviewer.selection?.items ?? [], marks, sharedItem);
        const record = <T,>(pick: (item: typeof draftItems[number]) => T | null | undefined) => Object.fromEntries(
          draftItems.flatMap((item) => { const value = pick(item); return value ? [[item.image_id, value]] : []; }),
        ) as Record<string, T>;
        return {
          ...reviewer,
          draft: {
            revision: 0, customerMemo: reviewer.selection?.customer_memo ?? "", updatedAt: null, updated_at: "",
            ...reviewer.draft,
            items: draftItems, selected_count: draftItems.length,
            selectedImageIds: draftItems.map((item) => item.image_id),
            ratings: record((item) => item.customer_rating),
            colorLabels: record((item) => item.customer_color_label),
            imageNotes: record((item) => item.memo),
          },
          selection: reviewer.selection
            ? { ...reviewer.selection, items: applyMarksToItems(reviewer.selection.items, marks, sharedItem) } : null,
        };
      }),
    } } : {}),
  };
}

type MarkOwner = Pick<PersonSelectAdminData["people"][number], "id" | "group_label" | "choices">;

/** 원본·그룹 화면에서 이 사진이 어느 고객의 선택인지 정한다. 한 명으로 정할 수 없으면 null. */
export function adminMarkOwnerId(
  image: Pick<PersonSelectAdminImage, "id" | "owner_person_id" | "owner_group" | "category_key">,
  people: readonly MarkOwner[],
): string | null {
  if (image.category_key !== "homeroom") return people.find((person) => person.id === image.owner_person_id)?.id ?? null;
  const members = people.filter((person) => person.group_label && person.group_label === image.owner_group);
  const choosers = members.filter((person) => person.choices.some((choice) => choice.image_id === image.id));
  const candidates = choosers.length ? choosers : members;
  return candidates.length === 1 ? candidates[0].id : null;
}
