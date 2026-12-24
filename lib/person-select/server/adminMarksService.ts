import type { SupabaseClient } from "@supabase/supabase-js";

import { adminMarkOf, applyMarksToItems, isAdminMarkSelected, type AdminMarkInput } from "../adminMarks";
import { canAccessImageRecord, effectiveExtraMax, pickLimit } from "../core";
import { normalizeCustomerColorLabel, normalizeCustomerRating } from "../customerSelection";
import { readAllPersonSelectRows } from "../paging";
import { getLatestSharedPersonSelectSelection } from "../sharedSelection";
import type { PersonSelectCategory, PersonSelectOrderItem } from "../types";
import { choiceMarkColumnsMissing } from "./choiceMarkColumns";

export class AdminMarksError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

/** notices는 저장은 됐지만 관리자가 알아야 할 일이다. */
export type AdminMarksResult = { saved: number; notices: string[] };

type MarksEvent = {
  id: string;
  access_mode: string;
  delivery_mode?: string | null;
  categories: PersonSelectCategory[] | null;
  extra_price?: number | null;
  extra_max?: number | null;
};
type ChoiceRow = {
  id: string; person_id: string; image_id: string; category_key: string; memo: string; retouch_keys: string[];
  customer_rating?: number | null; customer_color_label?: number | null;
};
type SharedItem = { image_id: string; customer_rating?: number | null; customer_color_label?: number | null; memo?: string };

const SHARED_SAVE_ATTEMPTS = 3;

function must<T>({ data, error }: { data: T; error: unknown }) {
  if (error) throw error;
  return data;
}

async function saveIndividualMarks(db: SupabaseClient, event: MarksEvent, marks: AdminMarkInput[]): Promise<AdminMarksResult> {
  const imageIds = [...new Set(marks.map((mark) => mark.imageId))];
  const ownerIds = [...new Set(marks.map((mark) => mark.ownerId))];
  const [people, images, choices] = await Promise.all([
    db.from("person_select_people").select("id,display_name,group_label,orders").eq("event_id", event.id).in("id", ownerIds).then(must),
    db.from("person_select_images").select("id,category_key,owner_person_id,owner_group").eq("event_id", event.id).in("id", imageIds).then(must),
    readAllPersonSelectRows<ChoiceRow>((from, to) => db.from("person_select_choices").select("*")
      .eq("event_id", event.id).in("person_id", ownerIds).order("id").range(from, to)),
  ]);
  const personById = new Map((people ?? []).map((person) => [person.id as string, person]));
  const imageById = new Map((images ?? []).map((image) => [image.id as string, image]));
  const rows = choices;
  const choiceByKey = new Map(rows.map((choice) => [`${choice.person_id}:${choice.image_id}`, choice]));
  for (const { ownerId, imageId } of marks) {
    const person = personById.get(ownerId);
    const image = imageById.get(imageId);
    if (!person || !image || !canAccessImageRecord({
      personId: ownerId, groupLabel: person.group_label, categoryKey: image.category_key,
      imageOwnerPersonId: image.owner_person_id, imageOwnerGroup: image.owner_group,
    })) throw new AdminMarksError("이 고객의 사진이 아닌 항목이 있어 저장하지 않았습니다. 새로고침 후 다시 시도해 주세요.", 409);
  }

  const now = new Date().toISOString();
  const history: Record<string, unknown>[] = [];
  const removedIds: string[] = [];
  const saves = new Map<string, Record<string, unknown>>();
  let ordered = 0;
  const added = new Map<string, number>();
  const count = (personId: string, categoryKey: string, delta: number) => {
    const key = `${personId}:${categoryKey}`;
    added.set(key, (added.get(key) ?? 0) + delta);
  };
  for (const mark of marks) {
    const key = `${mark.ownerId}:${mark.imageId}`;
    const existing = choiceByKey.get(key);
    const categoryKey = existing?.category_key ?? imageById.get(mark.imageId)!.category_key as string;
    if (!isAdminMarkSelected(mark)) {
      if (!existing) continue;
      const orders = (personById.get(mark.ownerId)!.orders ?? []) as PersonSelectOrderItem[];
      if (orders.some((order) => order.image_id === mark.imageId)) { ordered += 1; continue; }
      removedIds.push(existing.id);
      count(mark.ownerId, categoryKey, -1);
    } else {
      const before = existing ? adminMarkOf(existing) : null;
      if (before && before.rating === mark.rating && before.colorLabel === mark.colorLabel) continue;
      if (!existing) count(mark.ownerId, categoryKey, 1);
      saves.set(key, {
        event_id: event.id, person_id: mark.ownerId, image_id: mark.imageId, category_key: categoryKey,
        // 고객이 적어 둔 요청은 그대로 두고, 뺐다가 다시 고를 때만 이전 요청을 되돌린다.
        memo: existing?.memo ?? mark.memo ?? "", retouch_keys: existing?.retouch_keys ?? mark.retouchKeys ?? [],
        customer_rating: mark.rating, customer_color_label: mark.colorLabel, updated_at: now,
      });
    }
    if (existing) history.push({
      choice_id: existing.id, person_id: existing.person_id, category_key: existing.category_key, image_id: existing.image_id,
      retouch_keys: existing.retouch_keys, memo: existing.memo, action: "admin_edit",
    });
  }

  if (history.length) must(await db.from("person_select_choice_history").insert(history));
  let marksStored = true;
  if (saves.size) {
    const options = { onConflict: "person_id,image_id" };
    const { error } = await db.from("person_select_choices").upsert([...saves.values()], options);
    if (error && !choiceMarkColumnsMissing(error)) throw error;
    if (error) {
      marksStored = false;
      must(await db.from("person_select_choices").upsert([...saves.values()].map((row) => {
        const choice = { ...row };
        delete choice.customer_rating;
        delete choice.customer_color_label;
        return choice;
      }), options));
    }
  }
  if (removedIds.length) must(await db.from("person_select_choices").delete().in("id", removedIds));

  const notices: string[] = [];
  if (!marksStored) notices.push("선택만 저장했습니다. 별점·컬러를 저장하려면 DB 업데이트가 필요합니다.");
  if (ordered) notices.push(`액자·앨범에 주문한 사진 ${ordered}장은 빼지 않았습니다. 주문을 먼저 바꿔 주세요.`);
  for (const [key, delta] of added) {
    if (delta <= 0) continue;
    const [personId, categoryKey] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    const category = event.categories?.find((item) => item.key === categoryKey);
    if (!category) continue;
    const limit = pickLimit(category.pick, effectiveExtraMax(event));
    const total = rows.filter((choice) => choice.person_id === personId && choice.category_key === categoryKey).length + delta;
    if (total > limit) {
      notices.push(`${personById.get(personId)!.display_name} 고객의 선택이 ${total}장입니다. 정한 수량은 ${limit}장이라, 고객이 다시 제출하려면 줄이거나 수량을 늘려야 합니다.`);
    }
  }
  return { saved: saves.size + removedIds.length, notices };
}

async function saveSharedMarks(db: SupabaseClient, event: MarksEvent, reviewerId: string, marks: AdminMarkInput[]): Promise<AdminMarksResult> {
  const imageIds = marks.map((mark) => mark.imageId);
  const [reviewer, images, submission] = await Promise.all([
    db.from("person_select_shared_reviewers").select("id,active").eq("event_id", event.id).eq("id", reviewerId).maybeSingle().then(must),
    db.from("person_select_images").select("id").eq("event_id", event.id).in("id", imageIds).then(must),
    getLatestSharedPersonSelectSelection(db, event.id, reviewerId),
  ]);
  if (!reviewer) throw new AdminMarksError("검토자를 찾을 수 없습니다. 새로고침 후 다시 시도해 주세요.", 404);
  if (!reviewer.active) throw new AdminMarksError("사용 중지된 검토자의 선택은 바꿀 수 없습니다.", 409);
  if ((images ?? []).length !== imageIds.length) throw new AdminMarksError("이 프로젝트에 없는 사진이 있어 저장하지 않았습니다.", 409);

  const byImage = new Map(marks.map((mark) => [mark.imageId, mark]));
  const edited = (items: readonly SharedItem[]) => applyMarksToItems<SharedItem>(items, byImage, (mark) => ({
    image_id: mark.imageId, memo: mark.memo ?? "",
  })).map((item) => ({
    image_id: item.image_id, memo: item.memo ?? "",
    customer_rating: normalizeCustomerRating(item.customer_rating),
    customer_color_label: normalizeCustomerColorLabel(item.customer_color_label),
  }));

  for (let attempt = 1; ; attempt += 1) {
    const draft = must(await db.from("person_select_shared_drafts").select("revision,items,customer_memo")
      .eq("event_id", event.id).eq("reviewer_id", reviewerId).maybeSingle());
    const { error } = await db.rpc("save_person_select_shared_draft_v2", {
      p_event_id: event.id,
      p_reviewer_id: reviewerId,
      p_expected_revision: Number(draft?.revision ?? 0),
      p_items: edited(draft ? (Array.isArray(draft.items) ? draft.items : []) : submission?.items ?? []),
      p_customer_memo: draft?.customer_memo ?? submission?.customer_memo ?? "",
    });
    if (!error) break;
    // 고객이 같은 순간에 고르고 있으면 최신 선택을 다시 읽어 그 위에 얹는다.
    if (!/draft_revision_conflict|40001|PT409/iu.test(`${error.message ?? ""} ${error.code ?? ""}`)) throw error;
    if (attempt === SHARED_SAVE_ATTEMPTS) throw new AdminMarksError("고객이 지금 사진을 고르고 있어 저장하지 못했습니다. 잠시 후 다시 시도해 주세요.", 409);
  }
  if (submission) {
    must(await db.rpc("submit_person_select_shared_v2", {
      p_event_id: event.id,
      p_reviewer_id: reviewerId,
      p_request_key: `admin-${crypto.randomUUID()}`,
      p_items: edited(submission.items).map((item) => ({
        image_id: item.image_id, rating: item.customer_rating, color_label: item.customer_color_label, memo: item.memo,
      })),
      p_customer_memo: submission.customer_memo ?? "",
    }));
  }
  return { saved: marks.length, notices: [] };
}

/** 관리자가 사진프로젝트에서 고친 선택·별점·컬러를 고객 선택본에 바로 저장한다. 제출 상태는 바꾸지 않는다. */
export async function saveAdminMarks(db: SupabaseClient, eventId: string, marks: AdminMarkInput[]): Promise<AdminMarksResult> {
  const event = must(await db.from("person_select_events").select("*").eq("id", eventId).maybeSingle()) as MarksEvent | null;
  if (!event) throw new AdminMarksError("프로젝트를 찾을 수 없습니다.", 404);
  if (event.delivery_mode === "gallery") throw new AdminMarksError("행사 갤러리에서는 고객 선택을 바꿀 수 없습니다.", 409);
  if (event.access_mode !== "project_shared") return saveIndividualMarks(db, event, marks);
  const byReviewer = new Map<string, AdminMarkInput[]>();
  for (const mark of marks) byReviewer.set(mark.ownerId, [...byReviewer.get(mark.ownerId) ?? [], mark]);
  const result: AdminMarksResult = { saved: 0, notices: [] };
  for (const [reviewerId, own] of byReviewer) result.saved += (await saveSharedMarks(db, event, reviewerId, own)).saved;
  return result;
}
