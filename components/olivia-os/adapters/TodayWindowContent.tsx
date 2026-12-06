"use client";

import { DesktopWidgets, type HomeFilter } from "../DesktopWidgets";
import type { WindowContext } from "@/lib/store/useOliviaDesktopStore";
import styles from "./TodayWindowContent.module.css";

export function TodayWindowContent({ filter }: { filter?: HomeFilter; context?: WindowContext } = {}) {
  return <div className={styles.root}><DesktopWidgets windowMode filter={filter} /></div>;
}
