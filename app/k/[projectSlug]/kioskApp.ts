import type { KioskProject } from "@/lib/photo-share/kiosk/types";

export function kioskAppPresentation(project: KioskProject) {
  const path = `/k/${encodeURIComponent(project.slug)}`;
  return {
    path,
    name: project.event_name || project.title,
    color: project.grid_theme === "light" ? "#F4F3F0" : "#26306E",
    icon(size: 180 | 192 | 512) {
      const version = encodeURIComponent(project.logo_asset_id ?? "default");
      return `${path}/icon.png?size=${size}&v=${version}`;
    },
  };
}
