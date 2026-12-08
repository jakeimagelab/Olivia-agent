import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { calculateWindowTileBounds } from "@/lib/olivia/desktop/windowTiling";
import { resetDesktopSession, useOliviaDesktopStore } from "@/lib/store/useOliviaDesktopStore";
import { calculateCompactChatWidth } from "@/components/olivia-os/window/compactChatLayout";

function open(id: string, zSize = 400) {
  useOliviaDesktopStore.getState().openApp({ appId: id, title: id, width: zSize, height: 300 });
}

describe("Olivia desktop convenience controls", () => {
  beforeEach(() => {
    resetDesktopSession();
    useOliviaDesktopStore.setState({ workspaceWidth: 1200, workspaceHeight: 800, tiledSnapshot: null });
  });

  it("calculates a 2 × 2 grid for four windows", () => {
    expect(calculateWindowTileBounds(4, 1200, 704)).toEqual([
      { x: 0, y: 0, width: 596, height: 348 },
      { x: 604, y: 0, width: 596, height: 348 },
      { x: 0, y: 356, width: 596, height: 348 },
      { x: 604, y: 356, width: 596, height: 348 },
    ]);
  });

  it("gives the final partial row its remaining full width", () => {
    const bounds = calculateWindowTileBounds(3, 1200, 704);
    expect(bounds).toHaveLength(3);
    expect(bounds[2]).toEqual({ x: 0, y: 356, width: 1200, height: 348 });
  });

  it("tiles active windows and restores their precise prior bounds", () => {
    open("one", 360);
    open("two", 410);
    open("three", 470);
    const before = Object.fromEntries(Object.entries(useOliviaDesktopStore.getState().windows).map(([id, win]) => [id, {
      x: win.x, y: win.y, width: win.width, height: win.height,
    }]));

    useOliviaDesktopStore.getState().tileWindows();
    const tiled = useOliviaDesktopStore.getState();
    expect(tiled.tiledSnapshot).toEqual(before);
    expect(tiled.windows.three).toMatchObject({ x: 0, y: 356, width: 1200, height: 348, snapMode: "none" });

    tiled.untileWindows();
    expect(useOliviaDesktopStore.getState().tiledSnapshot).toBeNull();
    for (const [id, bounds] of Object.entries(before)) {
      expect(useOliviaDesktopStore.getState().windows[id]).toMatchObject(bounds);
    }
  });

  it("leaves minimized windows untouched", () => {
    open("one");
    open("two");
    useOliviaDesktopStore.getState().minimizeWindow("two");
    const minimizedBefore = useOliviaDesktopStore.getState().windows.two;

    useOliviaDesktopStore.getState().tileWindows();
    expect(useOliviaDesktopStore.getState().windows.one).toMatchObject({ x: 0, y: 0, width: 1200, height: 704 });
    expect(useOliviaDesktopStore.getState().windows.two).toEqual(minimizedBefore);
  });

  it("keeps distinct Bridge tools and the ordinary photo workspace in separate windows", () => {
    open("photo-workspace");
    const desktop = useOliviaDesktopStore.getState();
    const context = { routeHref: "/photo-tools/raw-match?folder=nas%3Aroot%2Ftest" };
    const input = { appId: "photo-workspace", title: "RAW 매칭", width: 900, height: 700, context };
    desktop.openApp(input);
    const firstRequest = useOliviaDesktopStore.getState().windows["photo-tool:raw-match"].context?.launchRequestId;
    desktop.openApp({ ...input, context: { routeHref: "/photo-tools/resize?folder=nas%3Aroot%2Ftest" } });
    expect(Object.keys(useOliviaDesktopStore.getState().windows)).toEqual(["photo-workspace", "photo-tool:raw-match", "photo-tool:resize"]);
    desktop.openApp(input);
    const current = useOliviaDesktopStore.getState();
    expect(current.activeWindowId).toBe("photo-tool:raw-match");
    expect(current.windows["photo-tool:raw-match"].context?.launchRequestId).not.toBe(firstRequest);
  });

  it("drops the restore snapshot after a manual move, new window, or workspace resize", () => {
    open("one");
    useOliviaDesktopStore.getState().tileWindows();
    useOliviaDesktopStore.getState().moveWindow("one", 32, 44);
    expect(useOliviaDesktopStore.getState().tiledSnapshot).toBeNull();

    useOliviaDesktopStore.getState().tileWindows();
    open("two");
    expect(useOliviaDesktopStore.getState().tiledSnapshot).toBeNull();

    useOliviaDesktopStore.getState().tileWindows();
    useOliviaDesktopStore.getState().reconcileWorkspace(1180, 800);
    expect(useOliviaDesktopStore.getState().tiledSnapshot).toBeNull();
  });

  it("uses command search and the full-screen app chat panel while retaining compact-chat compatibility", () => {
    const root = process.cwd();
    const search = readFileSync(resolve(root, "components/olivia-os/DesktopGlobalSearch.tsx"), "utf8");
    const desktop = readFileSync(resolve(root, "components/olivia-os/OliviaDesktop.tsx"), "utf8");
    const appWindow = readFileSync(resolve(root, "components/olivia-os/window/AppWindow.tsx"), "utf8");
    const appWindowCss = readFileSync(resolve(root, "components/olivia-os/window/AppWindow.module.css"), "utf8");
    const actions = readFileSync(resolve(root, "components/olivia-os/DesktopTopBarActions.tsx"), "utf8");
    const utilityStore = readFileSync(resolve(root, "lib/store/useOliviaDesktopUtilityStore.ts"), "utf8");
    const topBar = readFileSync(resolve(root, "components/olivia-os/DesktopTopBar.tsx"), "utf8");
    const desktopCss = readFileSync(resolve(root, "components/olivia-os/OliviaDesktop.module.css"), "utf8");
    expect(search).toContain('["k", "f"].includes(event.key.toLowerCase())');
    expect(search).toContain("useOliviaDesktopUtilityStore");
    expect(desktop).not.toContain("OliviaMiniChat");
    expect(appWindow).toContain("data-chat-compact");
    expect(appWindow).toContain('aria-label="채팅창 다시 키우기"');
    expect(appWindow).toContain('bottom: "var(--desktop-dock-bottom)"');
    expect(appWindow).toContain("new ResizeObserver(measureDock)");
    expect(appWindow).not.toContain("<WindowHeader");
    expect(appWindow).not.toContain("useWindowInteractions");
    expect(appWindowCss).toContain(":global(.olivia-composer-shell)");
    expect(appWindowCss).toContain(".chatCompactRestore");
    expect(appWindowCss).toContain(".fullScreen");
    expect(actions).toContain("toggleCompactChat");
    expect(actions).toContain("useOliviaConversationStore");
    expect(utilityStore).toContain("chatCompact");
    expect(utilityStore).not.toContain("messages:");
    expect(topBar).toContain('getOliviaApp("all-apps")');
    expect(topBar).toContain('작업실');
    expect(topBar).toContain('openWorkspace');
    expect(topBar).toContain('toggleAppChat');
    expect(desktopCss).toContain("--desktop-dock-bottom: 18px");
    expect(desktopCss).toContain('.desktopBody[data-chat-open="true"]');
    expect(desktopCss).toContain('.dockReveal:hover .dock');
  });

  it("keeps the Dock trigger centered instead of pinning it to a corner", () => {
    const root = process.cwd();
    const dock = readFileSync(resolve(root, "components/olivia-os/DesktopDock.tsx"), "utf8");
    const desktopCss = readFileSync(resolve(root, "components/olivia-os/OliviaDesktop.module.css"), "utf8");

    expect(dock).toContain("Math.abs(event.clientX - (window.innerWidth / 2)) <= 90");
    expect(dock).not.toContain("inDockCorner");
    expect(desktopCss).toMatch(/\.desktop \.dockHint,[\s\S]*?left:\s*50%;[\s\S]*?width:\s*132px;[\s\S]*?height:\s*3px;/);
  });

  it("keeps the home chat compact without exposing the background gallery name", () => {
    const root = process.cwd();
    const home = readFileSync(resolve(root, "components/olivia-os/HomeChat.tsx"), "utf8");
    const desktopCss = readFileSync(resolve(root, "components/olivia-os/OliviaDesktop.module.css"), "utf8");

    expect(home).not.toContain("homePhotoCredit");
    expect(desktopCss).not.toContain(".homePhotoCredit");
    expect(desktopCss).toContain("min-height: 104px;");
    expect(desktopCss).toContain("min-height: 64px;");
    expect(desktopCss).toContain("flex-basis: 42px;");
    expect(desktopCss).toContain('@media (max-width: 900px)');
    expect(desktopCss).toContain("min-height: 74px;");
  });

  it("fits compact chat beside the centered Dock without moving the Dock", () => {
    expect(calculateCompactChatWidth(1440, 680)).toBe(350);
    expect(calculateCompactChatWidth(1024, 524)).toBe(220);
    expect(calculateCompactChatWidth(1920, 680)).toBe(420);
  });
});
