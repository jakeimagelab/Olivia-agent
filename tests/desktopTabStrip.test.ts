import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ caseData: null as any }));
vi.mock("@/components/olivia-os/useDesktopCaseData", () => ({ useDesktopCaseData: () => state.caseData }));
vi.mock("@/components/olivia-os/adapters/TodayWindowContent", () => ({ TodayWindowContent: () => createElement("p", null, "홈 내용") }));
vi.mock("@/components/olivia-os/registry/oliviaAppRegistry", () => ({ getOliviaApp: () => undefined }));
vi.mock("@/components/olivia-os/useDesktopAppLauncher", () => ({ useDesktopAppLauncher: () => vi.fn() }));
vi.mock("@/components/olivia-os/DesktopAppChatPanel", () => ({ DesktopAppChatPanel: () => null }));
vi.mock("@/components/olivia/OliviaChatDockTarget", () => ({ default: () => null }));

import { DesktopCaseChrome } from "@/components/olivia-os/DesktopCaseChrome";

const NO_CASE = { clientId: undefined, workflowRunId: undefined, detail: null, galleries: [], loadState: "idle", enabled: false };
const render = (appId: string, context?: any) => renderToStaticMarkup(createElement(DesktopCaseChrome, { appId, context }, createElement("p", null, "앱 내용")));
/** 본문 위 탭 줄의 이름들. 탭 줄이 없으면 null. */
function tabStrip(html: string) {
  const strip = html.match(/<nav[^>]*role="tablist"[^>]*>(.*?)<\/nav>/)?.[1];
  return strip === undefined ? null : [...strip.matchAll(/<strong>(.*?)<\/strong>/g)].map(([, label]) => label);
}

beforeEach(() => { state.caseData = NO_CASE; });

describe("상단 탭 줄", () => {
  it("홈은 탭 줄·필터·이어 열기 없이 홈 내용만 보여준다", () => {
    const html = render("home");
    expect(tabStrip(html)).toBeNull();
    expect(html).toContain('data-has-tabs="false"');
    expect(html).toContain("홈 내용");
    for (const gone of ["최근 작업", "작업 종류", "사진·영상", "이어 열기"]) expect(html).not.toContain(gone);
  });

  it("일정은 화면 안의 월·주 버튼을 반복하는 탭 줄을 만들지 않는다", () => {
    const html = render("calendar");
    expect(tabStrip(html)).toBeNull();
    expect(html).toContain("앱 내용");
    for (const gone of ["월간 일정", "주간 일정"]) expect(html).not.toContain(gone);
    expect(readFileSync("components/calendar/CalendarWorkspace.tsx", "utf8")).not.toMatch(/olivia-shell-tab|olivia-calendar-view-mode/);
  });

  it("고객 건 화면에는 문서 탭이 그대로 나온다", () => {
    state.caseData = {
      clientId: "client-1", workflowRunId: "run-1", loadState: "ready", enabled: true,
      detail: { client: { id: "client-1", name: "글로리의원" }, workflowRun: { id: "run-1" }, resourceIds: { quote: "quote-1", conti: "conti-1" } },
      galleries: [{ id: "gallery-1", title: "글로리 셀렉", workflow_run_id: "run-1" }],
    };
    for (const appId of ["quote", "conti", "select-galleries"]) expect(tabStrip(render(appId))).toEqual(["견적서", "촬영 콘티", "사진 셀렉"]);
  });

  it("이동할 문서가 하나뿐이면 탭 줄을 만들지 않는다", () => {
    state.caseData = { ...NO_CASE, clientId: "client-1", workflowRunId: "run-1", enabled: true, detail: { resourceIds: { quote: "quote-1" } } };
    expect(tabStrip(render("quote"))).toBeNull();
  });

  it("고객관리의 목록·선택 고객 탭은 바꾸지 않는다", () => {
    expect(tabStrip(render("customer"))).toBeNull();
    expect(tabStrip(render("customer", { clientName: "글로리의원" }))).toEqual(["고객관리", "글로리의원"]);
  });
});
