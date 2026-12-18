import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PersonSelectMobileHome } from "@/components/person-select/PersonSelectMobileHome";
import { personSelectProgress } from "@/components/person-select/personSelectProgress";
import type { PersonSelectMeData } from "@/components/person-select/personSelectPublicModel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/person-select/usePersonSelectImages", () => ({
  usePersonSelectImages: () => ({
    loading: false, images: [],
    folders: {
      current: "가람",
      manifest: { folders: [
        { path: "가람", parentPath: "", name: "가람", totalCount: 6 },
        ...["개인", "셔츠", "스크럽"].map((name) => ({ path: `가람/${name}`, parentPath: "가람", name, totalCount: 2 })),
        { path: "가람/셔츠/정면", parentPath: "가람/셔츠", name: "정면", totalCount: 1 },
      ] },
    },
  }),
}));

function project(count = 0): PersonSelectMeData {
  return {
    event: {
      title: "프로필", slug: "profile", deadline_at: "2027-01-01", status: "open",
      locked: false, retouch_options: [], memo_max: 100,
    },
    person: { display_name: "가람", group_label: null, submitted_at: null },
    categories: [{
      key: "photo", label: "사진", image_count: 6, need: 4, max: 4, pick: 4,
      choices: Array.from({ length: count }, (_, index) => ({
        id: String(index), image_id: String(index), original_file_name: `${index}.jpg`,
        memo: "", retouch_keys: [], thumb_url: null, updated_at: "2026-12-18T00:00:00Z",
      })),
    }],
  };
}

function home(me: PersonSelectMeData, pendingSyncCount = 0) {
  return renderToStaticMarkup(createElement(PersonSelectMobileHome, {
    slug: me.event.slug, me, progress: personSelectProgress(me), pendingSyncCount,
  }));
}

describe("mobile photo project home", () => {
  it("exposes all immediate original folders without flattening their subfolders", () => {
    const html = home(project());
    for (const name of ["개인", "셔츠", "스크럽"]) expect(html).toContain(name);
    expect(html).not.toContain("정면");
    expect(html).toContain("전체 6장");
    expect(html).toContain("사진 고르기 시작");
  });

  it("distinguishes continuing, pending changes, lock and completion", () => {
    const me = project(4);
    expect(home(project(1))).toContain("사진 고르기 계속");
    expect(home(me)).toContain("선택 완료");
    expect(home(me, 1)).toMatch(/<button[^>]+disabled=""[^>]*>선택 완료/);
    me.event.locked = true;
    expect(home(me)).toContain("마감됐어요");
    expect(home(me)).not.toContain("선택 완료");
  });

  it("keeps an unfinished category visible when extra picks cover the total", () => {
    const me = project(4);
    me.categories[0].need = 2;
    me.categories.push({ ...me.categories[0], key: "group", label: "단체", choices: [] });
    const html = home(me);
    expect(html).toContain("단체");
    expect(html).toContain("2장 더");
    expect(html).not.toContain("선택 완료");
  });
});
