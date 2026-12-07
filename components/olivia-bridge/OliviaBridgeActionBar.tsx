"use client";

import {
  Check,
  ChevronDown,
  Images,
  Link2,
  PencilLine,
  Palette,
  Scaling,
  ScanSearch,
  Scissors,
  Users,
  type LucideIcon,
} from "lucide-react";
import { memo, useRef } from "react";

import type {
  PhotoFileOpsMode,
  PhotoSelectMode,
  PhotoWorkspaceMode,
} from "@/components/photo-workspace/types";
import type { BridgeStandaloneTool } from "@/lib/photo-bridge/photoToolLink";
import styles from "./OliviaBridgeWorkspace.module.css";

export type BridgeToolKey = "jpg-prep" | "select" | "raw-match" | "classification" | "tcut" | "resize" | "rename";

export type BridgeToolItem = {
  key: BridgeToolKey;
  label: string;
  icon: LucideIcon;
  mode: PhotoWorkspaceMode;
  selectMode?: PhotoSelectMode;
  fileOpsMode?: PhotoFileOpsMode;
};

export const BRIDGE_TOOL_ITEMS: BridgeToolItem[] = [
  { key: "jpg-prep", label: "JPG 정리", icon: Images, mode: "jpg-prep" },
  { key: "select", label: "사진 셀렉", icon: Check, mode: "select", selectMode: "manual" },
  { key: "raw-match", label: "RAW 매칭", icon: Link2, mode: "raw-match" },
  { key: "resize", label: "리사이즈", icon: Scaling, mode: "file-ops", fileOpsMode: "resize" },
  { key: "classification", label: "사진 분류", icon: ScanSearch, mode: "classification" },
  { key: "tcut", label: "T컷 정리", icon: Scissors, mode: "select", selectMode: "tcut" },
  { key: "rename", label: "이름변경", icon: PencilLine, mode: "file-ops", fileOpsMode: "rename" },
];

const SEND_TOOLS = [
  { key: "raw-match", label: "RAW 매칭", icon: Link2 },
  { key: "resize", label: "리사이즈", icon: Scaling },
  { key: "rename", label: "이름변경", icon: PencilLine },
  { key: "tcut", label: "T컷 정리", icon: Scissors },
  { key: "retouch", label: "사진 보정", icon: Palette },
  { key: "gallery-send", label: "고객 셀렉 갤러리로 보내기", icon: Images },
  { key: "customer-import", label: "고객 선택 불러오기", icon: Users },
] satisfies { key: BridgeStandaloneTool; label: string; icon: LucideIcon }[];

export const OliviaBridgeActionBar = memo(function OliviaBridgeActionBar({
  onSend, disabledReasonFor, unreadableFolderCount, ignoredCount,
}: {
  onSend: (key: BridgeStandaloneTool) => void;
  disabledReasonFor: (key: BridgeStandaloneTool) => string | undefined;
  unreadableFolderCount: number;
  ignoredCount: number;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  return <>
    <section className={styles.actionBar} aria-label="Bridge 사진 보내기">
      <details ref={menu} className={styles.workflowExtra} onKeyDown={(event) => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }}>
        <summary className={styles.bridgeSendButton}>보내기 <ChevronDown size={13} aria-hidden="true" /></summary>
        <div className={styles.workflowExtraMenu}>
          {SEND_TOOLS.map(({ key, label, icon: Icon }) => {
            const reason = disabledReasonFor(key);
            return <button key={key} type="button" disabled={Boolean(reason)} title={reason} onClick={() => {
              if (menu.current) menu.current.open = false;
              onSend(key);
            }}><Icon size={14} aria-hidden="true" />{label}</button>;
          })}
        </div>
      </details>
    </section>

    <footer className={styles.shortcutBar}>
      <div className={styles.shortcutHints}><span>⌘J JPG 정리 · ⌘S 사진 셀렉 · ⇧⌘S 분류 검토</span><span>M RAW 매칭 · R 리사이즈 · T T컷</span><span>드래그 영역 선택</span><span>⌘/Ctrl 클릭 추가 선택</span><span>Shift+←↑↓→ 범위 선택</span><span>⌘/Ctrl+A 전체 선택</span><span>⌘/Ctrl+B 선택 리뷰</span><span>← ↑ ↓ → 사진 이동</span><span>Space OS 창 미리보기</span><span>1–5 별점 · 0 해제</span><span>6–9 컬러 · 같은 키 해제</span><span>⌥⌘숫자 필터 · ⌥⌘A 전체 · ⌘F 검색</span><span>X 제외</span>{unreadableFolderCount ? <i>하위 폴더 {unreadableFolderCount}곳을 읽지 못함</i> : null}{ignoredCount ? <i>숨김·기타 {ignoredCount}개 제외</i> : null}</div>
    </footer>
  </>;
});
