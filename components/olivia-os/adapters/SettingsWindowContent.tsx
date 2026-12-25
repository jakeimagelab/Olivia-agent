"use client";

import dynamic from "next/dynamic";

const OliviaSettings = dynamic(() => import("@/components/settings/OliviaSettings").then((module) => module.OliviaSettings), {
  ssr: false,
  loading: () => <div style={{ padding: 24, fontSize: 12, color: "var(--muted)" }}>설정을 준비하는 중...</div>,
});

export function SettingsWindowContent() {
  return <OliviaSettings inWindow />;
}
