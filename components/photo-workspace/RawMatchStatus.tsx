"use client";

import type { CSSProperties } from "react";
import { rawMatchProgressPercent } from "@/lib/photo-bridge/rawMatchDelivery";
import styles from "./RawMatchStatus.module.css";

export function RawMatchCounts({
  counts, style,
}: {
  counts: ReadonlyArray<{ label: string; value: number; color?: string }>;
  style?: CSSProperties;
}) {
  return <dl className={styles.counts} style={style}>
    {counts.map(({ label, value, color }) => <div key={label}>
      <dt>{label}</dt><dd style={{ color }}>{value.toLocaleString("ko-KR")}</dd>
    </div>)}
  </dl>;
}

export function RawMatchProgress({ message, current, total }: { message: string; current: number; total: number }) {
  const percent = rawMatchProgressPercent(current, total);
  return <div className={styles.progress} role="status">
    <div><span>{message}</span><strong>{percent}%</strong></div>
    <progress max={100} value={percent} aria-label="RAW 매칭 진행률" />
  </div>;
}
