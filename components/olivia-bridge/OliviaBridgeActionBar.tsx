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
import { memo, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type {
  PhotoFileOpsMode,
  PhotoSelectMode,
  PhotoWorkspaceMode,
} from "@/components/photo-workspace/types";
import type { BridgeStandaloneTool } from "@/lib/photo-bridge/photoToolLink";
import type { BridgeSelectionSource } from "@/lib/photo-bridge/toolLinkage";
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
  onSend, disabledReasonFor, selectedCount, selectionSource, saveStatus, unreadableFolderCount, ignoredCount,
}: {
  onSend: (key: BridgeStandaloneTool) => void;
  disabledReasonFor: (key: BridgeStandaloneTool) => string | undefined;
  selectedCount: number;
  selectionSource: BridgeSelectionSource;
  saveStatus?: string;
  unreadableFolderCount: number;
  ignoredCount: number;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useLayoutEffect(() => {
    if (!open || !trigger.current || !menu.current) return;
    const button = trigger.current;
    const popover = menu.current;
    const viewport = window.visualViewport;
    const place = () => {
      const margin = 8;
      const bounds = button.getBoundingClientRect();
      const leftEdge = viewport?.offsetLeft ?? 0;
      const topEdge = viewport?.offsetTop ?? 0;
      const availableWidth = viewport?.width ?? document.documentElement.clientWidth;
      const rightEdge = leftEdge + availableWidth;
      const bottomEdge = topEdge + (viewport?.height ?? window.innerHeight);
      const width = Math.min(246, availableWidth - margin * 2);
      const menuBottom = Math.min(bounds.top - 6, bottomEdge - margin);
      popover.style.width = `${width}px`;
      popover.style.left = `${Math.max(leftEdge + margin, Math.min(bounds.right, rightEdge - margin) - width)}px`;
      popover.style.bottom = `${window.innerHeight - menuBottom}px`;
      popover.style.maxHeight = `${Math.max(0, menuBottom - topEdge - margin)}px`;
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !button.contains(event.target) && !popover.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      button.focus({ preventScroll: true });
    };
    place();
    (popover.querySelector<HTMLButtonElement>("button:enabled") ?? popover).focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(button);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  const source = selectionSource === "olivia" ? "올리비아" : selectionSource === "adobe" ? "어도비" : "둘 다";
  return <>
    <section className={styles.actionBar} aria-label="Bridge 사진 보내기">
      <p className={styles.selectionSaveSummary}><strong>선택 {selectedCount.toLocaleString("ko-KR")}장</strong> · 기준 {source}{saveStatus ? ` · ${saveStatus}` : null}</p>
      <button ref={trigger} type="button" className={styles.bridgeSendButton} aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => setOpen((current) => !current)}>
        보내기 <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open ? createPortal(
        <div ref={menu} id={menuId} className={styles.workflowExtraMenu} role="group" aria-label="보내기 작업" tabIndex={-1} onBlur={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current) setOpen(false);
        }}>
          {SEND_TOOLS.map(({ key, label, icon: Icon }) => {
            const reason = disabledReasonFor(key);
            return <button key={key} type="button" disabled={Boolean(reason)} title={reason} onClick={() => {
              setOpen(false);
              trigger.current?.focus({ preventScroll: true });
              onSend(key);
            }}><Icon size={14} aria-hidden="true" />{label}</button>;
          })}
        </div>, document.body,
      ) : null}
    </section>

    <footer className={styles.shortcutBar}>
      <div className={styles.shortcutHints}><span>⌘J JPG 정리 · ⌘S 사진 셀렉 · ⇧⌘S 분류 검토</span><span>M RAW 매칭 · R 리사이즈 · T T컷</span><span>드래그 영역 선택</span><span>⌘/Ctrl 클릭 추가 선택</span><span>Shift+←↑↓→ 범위 선택</span><span>⌘/Ctrl+A 전체 선택</span><span>⌘/Ctrl+B 선택 리뷰</span><span>← ↑ ↓ → 사진 이동</span><span>Space OS 창 미리보기</span><span>1–5 별점 · 0 해제</span><span>6–9 컬러 · 같은 키 해제</span><span>⌥⌘숫자 필터 · ⌥⌘A 전체 · ⌘F 검색</span><span>X 제외</span>{unreadableFolderCount ? <i>하위 폴더 {unreadableFolderCount}곳을 읽지 못함</i> : null}{ignoredCount ? <i>숨김·기타 {ignoredCount}개 제외</i> : null}</div>
    </footer>
  </>;
});
