"use client";

import { AppIcon as DesktopAppIcon, type IconName } from "@/components/AppIcon";
import { CalendarAppIcon } from "@/components/olivia-os/CalendarAppIcon";
import { MOBILE_TABS, type MobileTab } from "@/lib/olivia/mobile/navigation";
import { MoreHorizontal } from "lucide-react";
import styles from "./OliviaMobileShell.module.css";

const ICONS: Partial<Record<MobileTab, IconName>> = { home: "olivia", work: "work-log", "person-select": "select-gallery" };

export default function MobileBottomNav({ activeView, onNavigate }: {
  activeView: MobileTab | null;
  onNavigate: (view: MobileTab) => void;
}) {
  return (
    <nav className={styles.bottomNav} aria-label="모바일 주요 메뉴">
      {MOBILE_TABS.map(({ view, label }) => {
        const iconName = ICONS[view];
        return (
          <button
            key={view}
            type="button"
            className={activeView === view ? styles.bottomNavActive : undefined}
            aria-current={activeView === view ? "page" : undefined}
            onClick={() => onNavigate(view)}
          >
            <span className={styles.bottomNavIcon} aria-hidden="true">
              {view === "calendar" ? <CalendarAppIcon /> : iconName ? <DesktopAppIcon name={iconName} size={28} /> : <MoreHorizontal size={26} />}
            </span>
            <span className={styles.bottomNavLabel}>{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
