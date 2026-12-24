import { createElement, type KeyboardEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePersonSelectAdminPhotoNavigation } from "@/components/person-select/admin/hooks/usePersonSelectAdminPhotoNavigation";

class FakeElement {
  isContentEditable = false;
  dataset: Record<string, string> = {};
  constructor(private matches: string[] = [], dataset: Record<string, string> = {}) { this.dataset = dataset; }
  closest(selector: string) { return this.matches.some((match) => selector.includes(match)) ? this : null; }
}

type Options = Parameters<typeof usePersonSelectAdminPhotoNavigation>[0];

function setup(overrides: Partial<Options> = {}) {
  const options = {
    photoIds: ["a", "b", "c"], loadedCount: 3, onLoadMore: vi.fn(), selectedPhotoId: "b", onSelect: vi.fn(),
    previewPhotoId: null, onPreviewChange: vi.fn(), blocked: false, scope: "", handleSearchFilterShortcut: () => false,
    onResizeThumbnails: vi.fn(), onMoveOwner: vi.fn(), onOpenParentFolder: vi.fn(), onOpenFolder: vi.fn(), onMoveHistory: vi.fn(),
    ...overrides,
  } satisfies Options;
  let handle: (event: KeyboardEvent<HTMLElement>) => void = () => undefined;
  renderToStaticMarkup(createElement(function Probe() {
    handle = usePersonSelectAdminPhotoNavigation(options).handleKeyboard;
    return null;
  }));
  const press = (key: string, init: Record<string, unknown> = {}) => {
    const event = { key, code: key === " " ? "Space" : key, target: new FakeElement(), nativeEvent: {}, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...init };
    handle(event as unknown as KeyboardEvent<HTMLElement>);
    return event;
  };
  return { options, press };
}

describe("사진프로젝트 키 조작은 Bridge와 같다", () => {
  beforeEach(() => vi.stubGlobal("HTMLElement", FakeElement));
  afterEach(() => vi.unstubAllGlobals());

  it("확대 중 방향키로 앞뒤 사진을 보고 끝에서 멈춘다", () => {
    for (const [key, next] of [["ArrowRight", "c"], ["ArrowDown", "c"], ["ArrowLeft", "a"], ["ArrowUp", "a"]]) {
      const { options, press } = setup({ previewPhotoId: "b" });
      press(key);
      expect(options.onPreviewChange).toHaveBeenCalledWith(next);
      expect(options.onSelect).toHaveBeenCalledWith(next);
    }
    const last = setup({ previewPhotoId: "c", selectedPhotoId: "c" });
    last.press("ArrowRight");
    expect(last.options.onPreviewChange).not.toHaveBeenCalled();
  });

  it("스페이스로 열고 닫으며, 길게 눌러도 깜빡이지 않는다", () => {
    const closed = setup();
    closed.press(" ");
    expect(closed.options.onPreviewChange).toHaveBeenCalledWith("b");
    const open = setup({ previewPhotoId: "b" });
    open.press(" ", { repeat: true });
    expect(open.options.onPreviewChange).not.toHaveBeenCalled();
    open.press(" ");
    expect(open.options.onPreviewChange).toHaveBeenCalledWith(null);
  });

  it("고객 이동은 ⌥↑↓, 폴더 이동은 ⌘ 키로만 한다", () => {
    const { options, press } = setup();
    press("ArrowDown", { altKey: true });
    expect(options.onMoveOwner).toHaveBeenCalledWith(1);
    press("ArrowUp", { metaKey: true });
    expect(options.onOpenParentFolder).toHaveBeenCalledOnce();
    press("ArrowDown", { metaKey: true, target: new FakeElement(["data-bridge-folder-path"], { bridgeFolderPath: "A/속" }) });
    expect(options.onOpenFolder).toHaveBeenCalledWith("A/속");
    press("[", { metaKey: true, code: "BracketLeft" });
    expect(options.onMoveHistory).toHaveBeenCalledWith(-1);
    expect(options.onSelect).not.toHaveBeenCalled();
  });

  it("입력칸과 열린 창에서는 사진을 옮기지 않는다", () => {
    const typing = setup();
    expect(typing.press("ArrowDown", { altKey: true, target: new FakeElement(["input"]) }).preventDefault).not.toHaveBeenCalled();
    const blocked = setup({ blocked: true });
    blocked.press("ArrowDown", { altKey: true });
    blocked.press(" ");
    for (const { options } of [typing, blocked]) {
      expect(options.onMoveOwner).not.toHaveBeenCalled();
      expect(options.onPreviewChange).not.toHaveBeenCalled();
    }
  });

  it("숫자와 X로 별점·컬러·빼기를 하고, 확대 중에는 보고 있는 사진만 바꾼다", () => {
    const onMark = vi.fn();
    const grid = setup({ onMark });
    grid.press("4");
    grid.press("0");
    grid.press("7");
    grid.press("ㅌ", { code: "KeyX" });
    expect(onMark.mock.calls).toEqual([
      [{ kind: "rating", rating: 4 }, null], [{ kind: "rating", rating: 0 }, null],
      [{ kind: "color", label: 7 }, null], [{ kind: "remove" }, null],
    ]);
    onMark.mockClear();
    setup({ onMark, previewPhotoId: "b" }).press("x");
    expect(onMark).toHaveBeenCalledWith({ kind: "remove" }, ["b"]);
    onMark.mockClear();
    grid.press("5", { metaKey: true });
    grid.press("5", { target: new FakeElement(["input"]) });
    setup({ onMark, blocked: true }).press("5");
    expect(onMark).not.toHaveBeenCalled();
  });

  it("⌘A로 모두 고르고, 고칠 수 없는 화면에서는 아무 일도 하지 않는다", () => {
    const onSelectAll = vi.fn();
    setup({ onSelectAll }).press("a", { metaKey: true, code: "KeyA" });
    expect(onSelectAll).toHaveBeenCalledOnce();
    const readOnly = setup();
    expect(readOnly.press("a", { metaKey: true, code: "KeyA" }).preventDefault).not.toHaveBeenCalled();
    expect(readOnly.press("5").preventDefault).not.toHaveBeenCalled();
  });
});
