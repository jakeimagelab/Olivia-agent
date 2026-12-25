import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");

describe("Olivia mobile PWA shell", () => {
  it("uses the visual viewport to keep the chat composer in view above the iOS keyboard", () => {
    const chat = read("components/olivia-mobile/MobileOliviaChat.tsx");
    const styles = read("components/olivia-mobile/OliviaMobileShell.module.css");

    expect(chat).toContain("window.visualViewport");
    expect(chat).toContain("viewport?.offsetTop");
    expect(chat).toContain('viewport?.addEventListener("resize", scheduleLayout)');
    expect(chat).toContain('viewport?.addEventListener("scroll", scheduleLayout');
    expect(chat).toContain("scrollToLatestMessage");
    expect(styles).toContain("--mobile-chat-height");
    expect(styles).toContain("--mobile-chat-offset-top");
  });

  it("keeps mobile navigation usable while removing non-home title bars and the narrow conversation guide", () => {
    const shell = read("components/olivia-mobile/OliviaMobileShell.tsx");
    const conversation = read("components/olivia-v2/OliviaConversation.tsx");
    expect(shell).toContain('navigation.view === "preview" ? null');
    expect(shell).toContain("window.history.back()");
    expect(conversation).toContain('variant !== "mobile" && exchanges.length >= 4');
    expect(conversation).toContain("if (isMobile) return;");
  });

  it("uses the installed-PWA safe areas as padding and requests a cover viewport", () => {
    const layout = read("app/layout.tsx");
    const styles = read("components/olivia-mobile/OliviaMobileShell.module.css");

    expect(layout).toContain('viewportFit: "cover"');
    expect(layout).toContain('statusBarStyle: "black-translucent"');
    expect(styles).toContain("safe-area-inset-top");
    expect(styles).toContain("safe-area-inset-bottom");
    expect(styles).toContain("safe-area-inset-left");
    expect(styles).toContain("safe-area-inset-right");
    expect(styles).toContain("bottom: 0;");
    expect(styles).toContain("--mobile-dock-space");
    expect(styles).toContain("height: var(--mobile-dock-space)");
    expect(styles).toContain("var(--mobile-dock-content-padding)");
  });

  it("preserves calendar gestures, and leaves page scrolling to the browser", () => {
    const shell = read("components/olivia-mobile/OliviaMobileShell.tsx");
    const calendar = read("components/olivia-mobile/MobileCalendar.tsx");
    const styles = read("components/olivia-mobile/OliviaMobileShell.module.css");

    expect(shell).not.toContain("SWIPEABLE_PRIMARY_VIEWS");
    expect(shell).not.toContain('document.body.style.overflow = "hidden"');
    expect(styles).toContain("position: relative");
    expect(styles).toContain("overflow: visible");
    expect(calendar).toContain("data-mobile-swipe-lock");
    expect(calendar).toContain("scheduleRequestText");
    expect(calendar).toContain("OverdueCard");
    expect(calendar).toContain("calendarEventScreen");
    expect(calendar).toContain('role="switch"');
    expect(calendar).toContain("calendarDateTimeInputs");
    expect(calendar).toContain("calendarPickerField");
    expect(calendar).toContain("formatPickerDate");
    expect(styles).toContain(".calendarPickerField input");
    expect(styles).toContain("opacity: 0");
  });

  it("uses non-destructive pinch zoom and dismissible photo-status cards", () => {
    const preview = read("components/olivia-mobile/MobileResourcePreview.tsx");
    const shell = read("components/olivia-mobile/OliviaMobileShell.tsx");
    const photoNotification = read("components/photo-storage/PhotoProjectNotification.tsx");

    expect(preview).toContain("PDF 저장");
    expect(preview).not.toContain("previewZoomControls");
    expect(preview).not.toContain("ZoomIn");
    expect(preview).not.toContain("ZoomOut");
    expect(preview).toContain("pinchRef");
    expect(preview).toContain("event.touches.length !== 2");
    expect(preview).toContain('{ passive: false }');
    expect(preview).toContain("clampPreviewZoom");
    expect(preview).toContain("applyPreviewZoom");
    expect(preview).toContain("requestAnimationFrame");
    expect(preview).toContain("previewZoomStage");
    expect(preview).not.toContain("--mobile-preview-zoom");
    expect(shell).toContain("onClose={closePreview}");
    expect(photoNotification).toContain("dismissCurrent");
    expect(photoNotification).toContain('aria-label="오류 알림 닫기"');
    expect(photoNotification).not.toContain('aria-label="알림 닫기" onClick={() => void runAction("defer")}');
  });

  it("supports mobile client detail editing and links to connected documents and device apps", () => {
    const clients = read("components/olivia-mobile/MobileClients.tsx");
    const more = read("components/olivia-mobile/MobileMore.tsx");
    const navigation = read("lib/olivia/mobile/navigation.ts");

    expect(clients).toContain('fetch("/api/clients?scope=list"');
    expect(clients).toContain('fetch(`/api/clients/${encodeURIComponent(clientId)}?${workflowRunId');
    expect(clients).toContain('strictWorkflowRunId=1');
    expect(clients).toContain('workflowMode=client-only');
    expect(clients).toContain('href={`tel:${phoneHref(phone)}`}');
    expect(clients).toContain('href={`sms:${phoneHref(phone)}`}');
    expect(clients).toContain("ClientFormModal");
    expect(clients).toContain('mode="edit"');
    expect(clients).toContain('mode="create"');
    expect(clients).toContain("MobileBottomSheet");
    expect(clients).toContain("onOpenPreview");
    expect(clients).toContain("onOpenConti");
    expect(clients).toContain("onOpenPersonSelect");
    expect(more).toContain('onNavigate("clients")');
    expect(navigation).toContain('"clients"');
  });

  it("uses the existing canonical conti read routes and keeps field completion local", () => {
    const conti = read("components/olivia-mobile/MobileContiFieldView.tsx");
    expect(conti).toContain('"/api/conti/runs?list=1&limit=60"');
    expect(conti).toContain('`/api/conti/runs/${encodeURIComponent(id)}`');
    expect(conti).toContain("localStorage");
    expect(conti).not.toContain('method: "PATCH"');
    expect(conti).toContain("wakeLock");
    expect(conti).toContain("setMode(value)");
    expect(conti).toContain("activeSceneIndex");
    expect(conti).toContain("mobileContiScenePager");
    expect(conti).toContain("scene.patient_role_text");
    expect(conti).not.toContain("advanceMode");
  });
});
