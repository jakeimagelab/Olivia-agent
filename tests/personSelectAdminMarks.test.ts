import { describe, expect, it, vi } from "vitest";

import type { PersonSelectAdminData } from "@/lib/person-select/adminData";
import { adminMarkOf, adminMarkOwnerId, nextAdminMarks, overlayAdminMarkEdits, parseAdminMarks, type AdminMarkInput } from "@/lib/person-select/adminMarks";
import { personSelectRawCopyResult } from "@/lib/person-select/rawCopyResult";
import { projectRawDirectory } from "@/components/person-select/admin/hooks/useProjectRawDirectory";
import { saveAdminMarks } from "@/lib/person-select/server/adminMarksService";
import { memorySupabase, type MemoryRow } from "./helpers/memorySupabase";

const image = (id: string, owner = "p1") => ({
  id, event_id: "e", owner_person_id: owner, owner_group: null, category_key: "portrait",
  original_file_name: `${id}.JPG`, source_rel_path: `가람/${id}.JPG`, sort_order: 0,
});
const choice = (id: string, extra: MemoryRow = {}) => ({
  id: `c-${id}`, event_id: "e", person_id: "p1", image_id: id, category_key: "portrait", memo: "", retouch_keys: [], ...extra,
});
const mark = (imageId: string, rating: AdminMarkInput["rating"], extra: Partial<AdminMarkInput> = {}): AdminMarkInput => ({
  ownerId: "p1", imageId, rating, colorLabel: null, ...extra,
});

function project(choices: MemoryRow[], person: MemoryRow = {}, event: MemoryRow = {}) {
  return memorySupabase({
    person_select_events: [{ id: "e", access_mode: "individual_pin", delivery_mode: "review", categories: [{ key: "portrait", label: "프로필", pick: 2 }], extra_price: 0, extra_max: 0, ...event }],
    person_select_people: [{ id: "p1", event_id: "e", display_name: "가람", group_label: null, orders: [], submitted_at: "2026-12-01", ...person }],
    person_select_images: [image("a"), image("b"), image("c"), image("other", "p2")],
    person_select_choices: choices,
    person_select_choice_history: [],
  });
}

describe("관리자 별점·컬러 규칙", () => {
  it("표시 없이 저장된 옛 선택은 ★5로 읽고 컬러만 있으면 별점을 만들지 않는다", () => {
    expect(adminMarkOf({})).toEqual({ rating: 5, colorLabel: null });
    expect(adminMarkOf({ customer_rating: null, customer_color_label: 7 })).toEqual({ rating: null, colorLabel: 7 });
  });

  it("모두 같은 컬러일 때만 다시 눌러 지우고, 0은 컬러를 남긴다", () => {
    const mixed = [{ rating: 5, colorLabel: 6 }, { rating: 3, colorLabel: null }] as const;
    expect(nextAdminMarks(mixed, { kind: "color", label: 6 }).map((item) => item.colorLabel)).toEqual([6, 6]);
    expect(nextAdminMarks([mixed[0]], { kind: "color", label: 6 })).toEqual([{ rating: 5, colorLabel: null }]);
    expect(nextAdminMarks([mixed[0]], { kind: "rating", rating: 0 })).toEqual([{ rating: null, colorLabel: 6 }]);
    expect(nextAdminMarks([mixed[0]], { kind: "remove" })).toEqual([{ rating: null, colorLabel: null }]);
  });

  it("반 사진은 고객이 한 명으로 정해질 때만 고친다", () => {
    const homeroom = { ...image("h"), owner_person_id: null, owner_group: "1반", category_key: "homeroom" };
    const person = (id: string, choices: string[] = []) => ({ id, group_label: "1반", choices: choices.map((item) => ({ image_id: item })) as never });
    expect(adminMarkOwnerId(homeroom, [person("x")])).toBe("x");
    expect(adminMarkOwnerId(homeroom, [person("x"), person("y")])).toBeNull();
    expect(adminMarkOwnerId(homeroom, [person("x"), person("y", ["h"])])).toBe("y");
  });

  it("잘못된 값은 받지 않는다", () => {
    const id = "2937b88f-5b95-4751-a6f8-11f37b3ce310";
    const valid = { ownerId: id, imageId: id, rating: 4, colorLabel: null };
    expect(parseAdminMarks([valid])).toEqual([valid]);
    for (const bad of [{ ...valid, rating: 6 }, { ...valid, colorLabel: 5 }, { ...valid, ownerId: "x" }, null]) expect(parseAdminMarks([bad])).toBeNull();
  });

  it("저장 전에도 화면 데이터에 바로 반영하고 순서와 메모를 지킨다", () => {
    const data = { people: [{ id: "p1", choices: [choice("a", { memo: "피부" }), choice("b")] }] } as unknown as PersonSelectAdminData;
    const viewed = overlayAdminMarkEdits(data, [
      { ...mark("a", 3), image: image("a") }, { ...mark("b", null), image: image("b") }, { ...mark("c", 5), image: image("c") },
    ]);
    expect(viewed.people[0].choices.map((item) => [item.id, item.customer_rating, item.memo])).toEqual([["c-a", 3, "피부"], ["pending:c", 5, ""]]);
    expect(data.people[0].choices).toHaveLength(2);
  });
});

describe("관리자 선택 저장", () => {
  it("추가·수정·빼기를 저장하고 제출 상태와 고객 메모를 지킨다", async () => {
    const db = project([choice("a", { memo: "피부" }), choice("b")]);
    const result = await saveAdminMarks(db as never, "e", [mark("a", 3), mark("b", null), mark("c", 4, { colorLabel: 8 })]);
    expect(result).toEqual({ saved: 3, notices: [] });
    expect(db.tables.person_select_choices.map((row) => [row.image_id, row.customer_rating, row.customer_color_label, row.memo]))
      .toEqual([["a", 3, null, "피부"], ["c", 4, 8, ""]]);
    expect(db.tables.person_select_choice_history.map((row) => [row.image_id, row.action])).toEqual([["a", "admin_edit"], ["b", "admin_edit"]]);
    expect(db.tables.person_select_people[0].submitted_at).toBe("2026-12-01");
  });

  it("다른 고객의 사진이면 아무것도 저장하지 않는다", async () => {
    const db = project([choice("a")]);
    await expect(saveAdminMarks(db as never, "e", [mark("a", null), mark("other", 5)])).rejects.toMatchObject({ status: 409 });
    expect(db.tables.person_select_choices).toHaveLength(1);
  });

  it("주문한 사진은 빼지 않고, 수량을 넘기면 저장하되 알려 준다", async () => {
    const db = project([choice("a"), choice("b")], { orders: [{ image_id: "a" }] });
    const result = await saveAdminMarks(db as never, "e", [mark("a", null), mark("c", 5)]);
    expect(db.tables.person_select_choices.map((row) => row.image_id)).toEqual(["a", "b", "c"]);
    expect(result.notices.join(" ")).toContain("주문한 사진 1장");
    expect(result.notices.join(" ")).toContain("선택이 3장");
  });

  it("행사 갤러리에서는 막는다", async () => {
    await expect(saveAdminMarks(project([], {}, { delivery_mode: "gallery" }) as never, "e", [mark("a", 5)])).rejects.toMatchObject({ status: 409 });
  });

  it("공용 프로젝트는 고객이 동시에 고르면 최신 선택 위에 다시 얹는다", async () => {
    const db = memorySupabase({
      person_select_events: [{ id: "e", access_mode: "project_shared" }],
      person_select_shared_reviewers: [{ id: "r", event_id: "e", active: true }],
      person_select_images: [image("a"), image("b"), image("c")],
      person_select_shared_selections: [],
      person_select_shared_drafts: [{ event_id: "e", reviewer_id: "r", revision: 3, customer_memo: "전체 밝게", items: [{ image_id: "a", customer_rating: 5, memo: "눈" }] }],
    });
    const rpc = vi.fn().mockImplementationOnce(async () => {
      db.tables.person_select_shared_drafts[0] = { ...db.tables.person_select_shared_drafts[0], revision: 4, items: [{ image_id: "a", customer_rating: 5, memo: "눈" }, { image_id: "b", customer_rating: 4 }] };
      return { error: { message: "draft_revision_conflict" } };
    }).mockResolvedValue({ error: null });
    await saveAdminMarks({ ...db, from: db.from.bind(db), rpc } as never, "e", [mark("a", 2, { ownerId: "r" }), mark("c", 5, { ownerId: "r" })]);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls[1][1]).toMatchObject({
      p_expected_revision: 4, p_customer_memo: "전체 밝게",
      p_items: [{ image_id: "a", customer_rating: 2, memo: "눈" }, { image_id: "b", customer_rating: 4 }, { image_id: "c", customer_rating: 5 }],
    });
  });
});

describe("사진프로젝트 RAW 매칭", () => {
  it("프로젝트 촬영 폴더를 이름이 같은 저장소의 실제 경로로 바꾼다", () => {
    const roots = [{ path: "root-0", displayName: "Workstation(M.2SSD)" }];
    const storage = { name: "Workstation(M.2SSD)", workerPath: "/Volumes/Workstation(M.2SSD)" };
    expect(projectRawDirectory("root-0/1216_서울온안과", roots, [storage])).toEqual({
      sourceKind: "nas", path: "/Volumes/Workstation(M.2SSD)/1216_서울온안과", label: "Workstation(M.2SSD)/1216_서울온안과",
    });
    expect(projectRawDirectory("root-0/1216_서울온안과", roots, [storage, storage])).toBeNull();
    expect(projectRawDirectory("root-0", roots, [storage])).toBeNull();
  });

  it("결과를 고객 이름과 함께 남기고 로우 셀렉 되돌리기 기록은 지우지 않는다", () => {
    const input = {
      mode: "move" as const, source: "picked" as const, ownerByPath: new Map([["가람/A.JPG".normalize("NFD"), "가람"]]),
      result: { ok: true as const, selected: 2, copied: 0, moved: 1, alreadyCopied: 0, missing: 1, duplicates: 0, failed: 0, outputDir: "/Volumes/S/Selected_RAW",
        issues: [{ kind: "missing" as const, fileName: "A", relativePath: "가람/A.JPG", detail: "없음" }] },
    };
    const copy = personSelectRawCopyResult({ ...input, previous: null });
    expect(copy).toMatchObject({ matchedCount: 1, transfer: "move", reviewRequired: [{ owner: "가람", reason: "raw_missing" }] });
    const previous = { mode: "mark", markedSidecars: [{ path: "a.xmp" }] };
    expect(personSelectRawCopyResult({ ...input, previous })).toEqual({ ...previous, copyResult: copy });
  });
});
