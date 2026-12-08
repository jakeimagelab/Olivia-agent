"use client";

import {
  Check,
  ChevronDown,
  Images,
  Link2,
  PencilLine,
  Scaling,
  ScanSearch,
  Scissors,
  type LucideIcon,
} from "lucide-react";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type {
  PhotoFileOpsMode,
  PhotoSelectMode,
  PhotoWorkspaceMode,
} from "@/components/photo-workspace/types";
import type { BridgeSelectionSource } from "@/lib/photo-bridge/toolLinkage";
import { BRIDGE_TOOL_COMMANDS, bridgeToolShortcutFromEvent, type BridgeToolCommand } from "@/lib/photo-bridge/toolShortcuts";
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

export const OliviaBridgeActionBar = memo(function OliviaBridgeActionBar({
  active, blocked, onRun, disabledReasonFor, folderName, selectedCount, selectionSource, selectionRating, saveStatus, unreadableFolderCount, ignoredCount,
}: {
  active: boolean;
  blocked: boolean;
  onRun: (key: BridgeToolCommand) => void;
  disabledReasonFor: (key: BridgeToolCommand) => string | undefined;
  folderName?: string;
  selectedCount: number;
  selectionSource: BridgeSelectionSource;
  selectionRating?: number;
  saveStatus?: string;
  unreadableFolderCount: number;
  ignoredCount: number;
}) {
  const [requestedOpen, setOpen] = useState(false);
  const open = requestedOpen && active && !blocked;
  const bar = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const menuId = useId();

  const close = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) (opener.current?.isConnected ? opener.current : trigger.current)?.focus({ preventScroll: true });
  }, []);
  const toggle = useCallback(() => {
    if (open) close(true);
    else if (active && !blocked) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOpen(true);
    }
  }, [active, blocked, close, open]);
  const run = useCallback((tool: BridgeToolCommand) => {
    if (disabledReasonFor(tool)) return;
    close();
    onRun(tool);
  }, [close, disabledReasonFor, onRun]);

  useEffect(() => {
    if (!active || blocked) close();
  }, [active, blocked, close]);

  useEffect(() => {
    if (!active) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const shortcut = bridgeToolShortcutFromEvent(event, open);
      if (shortcut || (open && ["Escape", "ArrowUp", "ArrowDown", "Enter"].includes(event.key))) {
        // Run physical letter keys even when the keyboard is sending Korean composition events.
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat && (shortcut || event.key === "Enter")) return;
        if (shortcut === "toggle") toggle();
        else if (shortcut) run(shortcut);
        else if (event.key === "Escape") close(true);
        else {
          const buttons = Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? []);
          if (!buttons.length) return;
          const current = buttons.findIndex((button) => button === document.activeElement);
          if (event.key === "Enter") buttons[Math.max(0, current)].click();
          else if (event.key === "ArrowDown") buttons[(current + 1) % buttons.length].focus();
          else buttons[(Math.max(0, current) - 1 + buttons.length) % buttons.length].focus();
        }
      }
    };
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  }, [active, close, open, run, toggle]);

  useLayoutEffect(() => {
    if (!open || !bar.current || !trigger.current || !menu.current) return;
    const toolbar = bar.current;
    const button = trigger.current;
    const popover = menu.current;
    const viewport = window.visualViewport;
    const place = () => {
      const margin = 8;
      const bounds = toolbar.getBoundingClientRect();
      const leftEdge = viewport?.offsetLeft ?? 0;
      const topEdge = viewport?.offsetTop ?? 0;
      const availableWidth = viewport?.width ?? document.documentElement.clientWidth;
      const rightEdge = leftEdge + availableWidth;
      const bottomEdge = topEdge + (viewport?.height ?? window.innerHeight);
      const width = Math.min(376, availableWidth - margin * 2);
      const centered = bounds.left + (bounds.width - width) / 2;
      const menuBottom = Math.min(bottomEdge - margin, Math.max(bounds.top - 8, topEdge + 64));
      popover.style.width = `${width}px`;
      popover.style.left = `${Math.max(leftEdge + margin, Math.min(centered, rightEdge - margin - width))}px`;
      popover.style.bottom = `${window.innerHeight - menuBottom}px`;
      popover.style.maxHeight = `${Math.max(0, menuBottom - topEdge - margin)}px`;
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !button.contains(event.target) && !popover.contains(event.target)) close();
    };
    place();
    (popover.querySelector<HTMLButtonElement>("button:enabled") ?? popover).focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(toolbar);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [close, open]);

  const source = selectionSource === "olivia" ? "올리비아" : selectionSource === "adobe" ? "어도비" : "둘 다";
  const selection = selectedCount
    ? `선택 ${selectedCount.toLocaleString("ko-KR")}장 (${source}${selectionRating ? ` ★${selectionRating}` : ""})`
    : "선택 없음 · 폴더 전체";
  const target = folderName ? `${folderName} · ${selection}` : "작업 창에서 폴더를 선택하세요.";
  return <>
    <section ref={bar} className={styles.actionBar} aria-label="Bridge 사진 보내기">
      <p className={styles.selectionSaveSummary}><strong>선택 {selectedCount.toLocaleString("ko-KR")}장</strong> · 기준 {source}{saveStatus ? ` · ${saveStatus}` : null}</p>
      <button ref={trigger} type="button" className={styles.bridgeSendButton} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={toggle}>
        보내기 <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open ? createPortal(
        <div ref={menu} id={menuId} className={styles.bridgeToolPopup} role="dialog" aria-label="Bridge 작업" tabIndex={-1}>
          <p className={styles.bridgeToolTarget} title={target}>{target}</p>
          <div className={styles.bridgeToolCommands}>
            {BRIDGE_TOOL_COMMANDS.map(({ tool, label, letter }) => {
              const reason = disabledReasonFor(tool);
              return <button key={tool} type="button" disabled={Boolean(reason)} aria-label={label} aria-describedby={reason ? `${menuId}-${letter}` : undefined} onClick={() => run(tool)}>
                <kbd aria-hidden="true">{letter}</kbd>
                <span>{label}{reason ? <small id={`${menuId}-${letter}`}>{reason}</small> : null}</span>
              </button>;
            })}
          </div>
        </div>, document.body,
      ) : null}
    </section>

    <footer className={styles.shortcutBar}>
      <div className={styles.shortcutHints}><span>⌘K 작업 열기 · 드래그 영역 선택 · ⌘/Ctrl 클릭 추가 선택</span>{unreadableFolderCount ? <i>하위 폴더 {unreadableFolderCount}곳을 읽지 못함</i> : null}{ignoredCount ? <i>숨김·기타 {ignoredCount}개 제외</i> : null}</div>
    </footer>
  </>;
});
