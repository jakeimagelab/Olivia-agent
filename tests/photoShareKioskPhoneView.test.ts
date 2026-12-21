import { describe, expect, it, vi } from "vitest";
import KioskPage, { generateViewport } from "@/app/k/[projectSlug]/page";
import KioskScreen, { ResponsiveKioskScreen } from "@/components/photo-share/kiosk/KioskScreen";

vi.mock("@/lib/photo-share/kiosk/server", () => ({
  findKioskProject: (_field: string, slug: string) => Promise.resolve({ slug, event_name: slug }),
}));

describe("public kiosk phone layout", () => {
  it.each([
    { slug: "kearney2026", screen: undefined, phone: true },
    { slug: "kearney2026", screen: "1", phone: false },
    { slug: "ihcf-2026", screen: undefined, phone: false },
  ])("selects the guest view and zoom policy for $slug (screen=$screen)", async ({ slug, screen, phone }) => {
    const props = { params: Promise.resolve({ projectSlug: slug }), searchParams: Promise.resolve({ screen }) };
    const [page, viewport] = await Promise.all([KioskPage(props), generateViewport(props)]);

    expect(page.type).toBe(phone ? ResponsiveKioskScreen : KioskScreen);
    expect(viewport.userScalable).toBe(phone);
    if (!phone) expect(page.props.screen).toBe(screen === "1");
  });
});
