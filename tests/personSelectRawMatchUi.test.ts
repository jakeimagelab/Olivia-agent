import { readFileSync } from "node:fs";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProjectRawMatchPanel } from "@/components/person-select/admin/ProjectRawMatchPanel";
import { RawMatchDialog } from "@/components/person-select/admin/RawMatchControls";
import { PERSON_SELECT_RAW_LABEL_NAMES, resolvePersonSelectRawMatchPathPlan } from "@/lib/person-select/rawMatch";

const page = readFileSync("app/(client-hub)/person-select/[id]/page.tsx", "utf8");
const rawMatchControls = readFileSync("components/person-select/admin/RawMatchControls.tsx", "utf8");
const rawPanel = readFileSync("components/person-select/admin/ProjectRawMatchPanel.tsx", "utf8");
const rawMatchController = readFileSync("components/person-select/admin/hooks/usePersonSelectRawMatchController.ts", "utf8");
const bridgeHeader = readFileSync("components/select-gallery/CustomerBridgeHeader.tsx", "utf8");
const bridgeCss = readFileSync("components/select-gallery/CustomerBridgeSelect.module.css", "utf8");
const workspace = readFileSync("components/person-select/admin/PersonSelectAdminBridgeWorkspace.tsx", "utf8");
const workspaceCss = readFileSync("components/person-select/admin/PersonSelectAdminBridgeWorkspace.module.css", "utf8");

type DialogOptions = {
  path?: string;
  connection?: Partial<ComponentProps<typeof RawMatchDialog>["connection"]>;
  runError?: string;
};

function confirmation(source: "submitted" | "current", shared = false, busy = false, options: DialogOptions = {}) {
  const onChange = () => {};
  const includeDraft = source === "current";
  return renderToStaticMarkup(createElement(RawMatchDialog, {
    source, onSourceChange: onChange,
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
    pathPlan: resolvePersonSelectRawMatchPathPlan(options.path ?? "project/JPG"),
    connection: {
      workerOnline: true, checkWorker: async () => {}, openPicker: onChange, linking: false,
      error: "", clearError: onChange, verifiedCount: null, ...options.connection,
    },
    busy, runError: options.runError ?? "", onClose: onChange, onRun: onChange,
  }));
}

describe("person select RAW match admin UI", () => {
  it("specifies project scope, draft inclusion and a single counted action for 로우 셀렉", () => {
    const submitted = confirmation("submitted");
    expect(submitted).toContain("표시 대상 1명 · 3장");
    expect(submitted).toContain("미제출 3장 제외");
    expect(submitted).toContain("검색·필터");
    expect(submitted).toContain("RAW 원본 옆의 XMP");
    expect(submitted).not.toContain("Selected_RAW");
    expect(submitted).toContain("가람");
    expect(submitted).toContain("누리");
    expect(submitted.match(/3장 로우 셀렉 실행/g)).toHaveLength(1);
    const current = confirmation("current");
    expect(current).toContain("표시 대상 2명 · 6장");
    expect(current).toContain("미제출 3장 포함");
    expect(current).toContain("6장 로우 셀렉 실행");
    expect(current).toContain("RAW 옆 XMP");
    expect(confirmation("current", false, true)).toMatch(/<button [^>]*disabled=""[^>]*><svg[\s\S]*?<\/svg>시작 중<\/button>/);
  });

  it("offers a direct JPG link without running RAW or re-uploading", () => {
    {
      const missing = confirmation("current", false, false, { path: "" });
      expect(missing).toContain("JPG 폴더 연결");
      expect(missing).toContain("고객별 폴더가 모두 들어 있는");
      expect(missing).toContain("사진은 다시 올리지 않습니다.");
      expect(missing).toContain("표시 대상 2명 · 6장");
      expect(missing).not.toMatch(/6장 로우 셀렉 실행|표시 위치/);
      const linking = confirmation("current", false, true, { path: "", connection: { linking: true } });
      expect(linking).toMatch(/<button [^>]*disabled=""[^>]*>폴더 확인 중<\/button>/);
      expect(linking).not.toContain("JPG 폴더 연결");
    }
    const linked = confirmation("current", false, false, { connection: { verifiedCount: 560 } });
    expect(linked).toContain("JPG 원본 560장 확인");
    expect(linked).toContain("폴더 변경");
    expect(linked).toContain("6장 로우 셀렉 실행");
    expect(linked).not.toContain("JPG 폴더 연결");
  });

  it("requires a live worker, offers retry and keeps the old path after a failed change", () => {
    for (const path of ["", "project/JPG"]) {
      const offline = confirmation("submitted", false, false, { path, connection: { workerOnline: false } });
      expect(offline).toContain("Mac Studio 다시 확인");
      expect(offline).not.toMatch(/3장 로우 셀렉 실행|JPG 폴더 연결/);
      const checking = confirmation("submitted", false, false, { path, connection: { workerOnline: null } });
      expect(checking).toContain("연결 확인 중");
      expect(checking).not.toMatch(/3장 로우 셀렉 실행|JPG 폴더 연결/);
    }
    const failed = confirmation("submitted", false, false, { connection: { error: "사진이 일치하지 않습니다." } });
    expect(failed).toContain("사진이 일치하지 않습니다.");
    expect(failed).toContain("기존 폴더 유지");
    expect(failed).toContain("JPG 폴더 연결");
    expect(failed).not.toContain("3장 로우 셀렉 실행");
  });

  it("keeps reviewer scope separate from individual customer folders", () => {
    const shared = confirmation("submitted", true);
    expect(shared).toContain("전체 합집합");
    expect(shared).toContain("표시할 사진 3장");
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
    expect(rawMatchController).toContain("로우 셀렉에서 JPG 폴더를 연결하세요.");
    expect(rawMatchController).toContain("const rawDisabled = rawBusy || !hasRawSelection;");
    expect(rawMatchController).toContain("Mac Studio 연결을 확인해 주세요.");
    expect(workspace).toContain("styles.rawHint");
    expect(page).toContain('sourceScope="person-select" purpose="nas-link"');
    expect(rawMatchController).toContain("고른 사진이 없어요.");
    expect(rawMatchControls).toContain("JPG 위치");
    expect(rawMatchControls).toContain("RAW 검색 범위");
    expect(rawMatchControls).toContain("표시 위치");
  });

  it("opens the real Bridge RAW 매칭 screen for the project selection", () => {
    expect(page).toContain("<ProjectRawMatchPanel");
    expect(page).toContain("openRawPanel(pickedPaths)");
    expect(rawPanel).toContain("<StandaloneBridgeRawMatch");
    const markup = renderToStaticMarkup(createElement(ProjectRawMatchPanel, {
      title: "서울온안과", sourcePath: "root-0/1216_서울온안과",
      scope: { source: "submitted", paths: ["가람/A.JPG", "가람/B.JPG"], excludedCount: 3 }, pickedCount: 0,
      reviewers: [], reviewerScope: "all", onSourceChange: () => {}, onReviewerScopeChange: () => {},
      onTransferQueued: () => {}, onClose: () => {},
    }));
    for (const text of ["최종 제출본 · 2장", "제출 전 3장 제외", "RAW 찾는 위치", "결과 폴더", "미리 확인", "RAW 복사 실행", "RAW 이동 실행", "ESC 프로젝트로"]) {
      expect(markup).toContain(text);
    }
    expect(markup).not.toContain("Bridge로");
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
