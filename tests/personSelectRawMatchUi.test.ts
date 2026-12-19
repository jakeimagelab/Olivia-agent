import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RawMatchDialog } from "@/components/person-select/admin/RawMatchControls";
import { PERSON_SELECT_RAW_LABEL_NAMES, resolvePersonSelectRawMatchPathPlan } from "@/lib/person-select/rawMatch";

const page = readFileSync("app/(client-hub)/person-select/[id]/page.tsx", "utf8");
const rawMatchControls = readFileSync("components/person-select/admin/RawMatchControls.tsx", "utf8");
const rawMatchController = readFileSync("components/person-select/admin/hooks/usePersonSelectRawMatchController.ts", "utf8");
const bridgeHeader = readFileSync("components/select-gallery/CustomerBridgeHeader.tsx", "utf8");
const bridgeCss = readFileSync("components/select-gallery/CustomerBridgeSelect.module.css", "utf8");
const workspace = readFileSync("components/person-select/admin/PersonSelectAdminBridgeWorkspace.tsx", "utf8");
const workspaceCss = readFileSync("components/person-select/admin/PersonSelectAdminBridgeWorkspace.module.css", "utf8");

function confirmation(source: "submitted" | "current", mode: "copy" | "mark", shared = false, busy = false) {
  const onChange = () => {};
  const includeDraft = source === "current";
  return renderToStaticMarkup(createElement(RawMatchDialog, {
    mode, onModeChange: onChange, source, onSourceChange: onChange,
    labelNames: PERSON_SELECT_RAW_LABEL_NAMES, onLabelNamesChange: onChange,
    isShared: shared, reviewerScope: "all", onReviewerScopeChange: onChange, reviewers: [],
    customerScope: shared ? null : {
      customerCount: includeDraft ? 2 : 1, draftCount: 3,
      rows: [
        { id: "a", name: "가람", submitted: true, count: 3, excluded: 0 },
        { id: "b", name: "누리", submitted: false, count: includeDraft ? 3 : 0, excluded: includeDraft ? 0 : 3 },
      ],
    },
    selectedCount: includeDraft ? 6 : 3, submittedCount: 3, currentCount: includeDraft ? 3 : 0,
    pathPlan: resolvePersonSelectRawMatchPathPlan("project/JPG"),
    busy, disabledReason: "", onClose: onChange, onRun: onChange,
  }));
}

describe("person select RAW match admin UI", () => {
  it("specifies project scope, draft inclusion and a single counted action for both RAW modes", () => {
    const submitted = confirmation("submitted", "copy");
    expect(submitted).toContain("매칭 대상 1명 · 3장");
    expect(submitted).toContain("미제출 3장 제외");
    expect(submitted).toContain("검색·필터");
    expect(submitted).toContain("고객별 폴더");
    expect(submitted).toContain("가람");
    expect(submitted).toContain("누리");
    expect(submitted.match(/3장 RAW 매칭 실행/g)).toHaveLength(1);
    const current = confirmation("current", "mark");
    expect(current).toContain("매칭 대상 2명 · 6장");
    expect(current).toContain("미제출 3장 포함");
    expect(current).toContain("6장 로우 셀렉 실행");
    expect(current).toContain("RAW 옆 XMP");
    expect(confirmation("current", "copy", false, true)).toMatch(/<button [^>]*disabled=""[^>]*><svg[\s\S]*?<\/svg>시작 중<\/button>/);
  });

  it("keeps reviewer scope separate from individual customer folders", () => {
    const shared = confirmation("submitted", "copy", true);
    expect(shared).toContain("전체 합집합");
    expect(shared).toContain("매칭할 사진 3장");
    expect(shared).not.toContain("고객별 선택본");
    expect(shared).not.toContain("고객별 폴더");
  });

  it("removes the separate title shell and places actions in the Bridge action bar", () => {
    expect(page).not.toContain('<div className={styles.titleRow}>');
    expect(page).not.toContain('<section className={styles.body}>');
    expect(workspace).toContain("안내 문구 복사");
    expect(workspace).toContain("RAW 매칭");
    expect(workspace).toContain("bridgeStyles.actionBar");
  });

  it("renders the shared admin RAW action before Bridge review", () => {
    const toolbar = bridgeHeader.slice(bridgeHeader.indexOf("{adminToolbarAction}"), bridgeHeader.indexOf("{adminToolbarStatus"));
    expect(toolbar.indexOf("{adminToolbarAction}")).toBeGreaterThanOrEqual(0);
    expect(toolbar.indexOf("onOpenReview")).toBeGreaterThan(toolbar.indexOf("{adminToolbarAction}"));
  });

  it("shows the submitted/current chooser and visible disabled reasons", () => {
    expect(rawMatchControls).toContain("지금 고른 상태");
    expect(rawMatchControls).toContain("최종 제출본만");
    expect(rawMatchController).toContain("원본 폴더를 Mac Studio 위치로 연결해 주세요.");
    expect(rawMatchController).toContain("Mac Studio가 꺼져 있어요.");
    expect(rawMatchController).toContain("고른 사진이 없어요.");
    expect(rawMatchControls).toContain("JPG 위치");
    expect(rawMatchControls).toContain("RAW 검색 범위");
    expect(rawMatchControls).toContain("결과 저장 위치");
  });

  it("keeps the customer Bridge footer above the mobile safe area", () => {
    expect(bridgeCss).toMatch(/\.footer\s*\{[\s\S]*?safe-area-inset-bottom/);
  });

  it("keeps labeled RAW actions available in the responsive Bridge action bar", () => {
    expect(workspace).toContain("RAW 매칭");
    expect(workspace).toContain("로우 셀렉");
    expect(workspaceCss).toMatch(/@container olivia-bridge \(max-width: 900px\)/);
    expect(workspaceCss).toMatch(/\.actionTools/);
  });
});
