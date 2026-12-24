"use client";

import { ArrowLeft, Ban, ChevronRight, Copy, FolderInput, Maximize2, PencilLine, Send, Star, Tag, Trash2, Wrench } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import type { BridgeFileAction } from "@/lib/photo-bridge/fileActions";
import { BRIDGE_COLOR_LABELS, type BridgeColorLabel } from "@/lib/photo-bridge/labels";
import { BRIDGE_TOOL_COMMANDS, type BridgeToolCommand } from "@/lib/photo-bridge/toolShortcuts";
import styles from "./OliviaBridgeWorkspace.module.css";

export type BridgePhotoContext = {
  anchor: HTMLElement;
  x: number;
  y: number;
  photo: BridgeJpgFile;
  files: readonly BridgeJpgFile[];
  isPhoto: boolean;
  folderGeneration: number;
};

const sendTools = BRIDGE_TOOL_COMMANDS.filter(({ tool }) =>
  tool === "raw-match" || tool === "resize" || tool === "tcut" || tool === "retouch" || tool === "gallery-send");
const colors = [6, 7, 8, 9] as const;
const stars = [1, 2, 3, 4, 5] as const;

function MenuItem({ icon, children, onClick, disabledReason, submenu = false, destructive = false }: {
  icon: ReactNode;
  children: ReactNode;
  onClick: () => void;
  disabledReason?: string;
  submenu?: boolean;
  destructive?: boolean;
}) {
  return <button type="button" role="menuitem" tabIndex={-1} className={styles.photoMenuItem}
    disabled={Boolean(disabledReason)} aria-haspopup={submenu ? "menu" : undefined}
    data-destructive={destructive || undefined} onClick={onClick}>
    {icon}<span>{children}{disabledReason ? <small>{disabledReason}</small> : null}</span>
    {submenu ? <ChevronRight size={14} aria-hidden="true" /> : null}
  </button>;
}

export function OliviaBridgePhotoMenu({ context, onClose, onOpen, onRating, onColor, onExcluded, onSend, onFileAction, fileReason, sendReason, rating,
  tools, excludeLabel = "셀렉 제외 전환" }: {
  context: Pick<BridgePhotoContext, "x" | "y" | "isPhoto"> & { photo: { name: string }; files: readonly unknown[] };
  onClose: (restoreFocus?: boolean) => void;
  onOpen: () => void;
  onRating: (value: number) => void;
  onColor: (value: BridgeColorLabel | null) => void;
  onExcluded: () => void;
  onSend: (tool: BridgeToolCommand) => void;
  /** 파일을 직접 다루지 않는 화면에서는 비워 두면 파일 메뉴가 나오지 않는다. */
  onFileAction?: (action: BridgeFileAction) => void;
  fileReason?: (action: BridgeFileAction) => string | undefined;
  sendReason: (tool: BridgeToolCommand) => string | undefined;
  rating: number | null;
  tools?: readonly BridgeToolCommand[];
  excludeLabel?: string;
}) {
  const [page, setPage] = useState<"actions" | "send" | "labels">("actions");
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const viewport = window.visualViewport;
    const place = () => {
      const margin = 8;
      const left = (viewport?.offsetLeft ?? 0) + margin;
      const top = (viewport?.offsetTop ?? 0) + margin;
      const width = Math.max(0, (viewport?.width ?? window.innerWidth) - margin * 2);
      const height = Math.max(0, (viewport?.height ?? window.innerHeight) - margin * 2);
      menu.style.maxWidth = `${width}px`;
      menu.style.maxHeight = `${height}px`;
      const { width: menuWidth, height: menuHeight } = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(left, Math.min(context.x, left + width - menuWidth))}px`;
      menu.style.top = `${Math.max(top, Math.min(context.y, top + height - menuHeight))}px`;
    };
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.contains(event.target)) onClose();
    };
    place();
    menu.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    document.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [context, onClose, page]);

  const run = (action: () => void) => {
    onClose(true);
    action();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    const { key } = event;
    if (key === "Tab" || key === "Escape") {
      event.preventDefault();
      onClose(true);
    } else if (key === "ArrowLeft" && page !== "actions") {
      event.preventDefault();
      setPage("actions");
    } else if (key === "ArrowRight" && event.target instanceof HTMLButtonElement && event.target.hasAttribute("aria-haspopup")) {
      event.preventDefault();
      event.target.click();
    } else if (key === "ArrowUp" || key === "ArrowDown" || key === "Home" || key === "End") {
      event.preventDefault();
      const entries = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? []);
      if (!entries.length) return;
      const index = entries.findIndex((button) => button === document.activeElement);
      const next = key === "Home" ? 0 : key === "End" ? entries.length - 1
        : (index + (key === "ArrowDown" ? 1 : -1) + entries.length) % entries.length;
      entries[next]?.focus();
    }
  };

  const heading = context.files.length === 1 ? context.photo.name : `파일 ${context.files.length.toLocaleString("ko-KR")}개 선택`;
  return createPortal(<div ref={menuRef} role="menu" aria-label={page === "send" ? "사진 작업" : page === "labels" ? "사진 레이블" : "Bridge 파일 메뉴"}
    className={styles.photoContextMenu} onKeyDown={onKeyDown} onContextMenu={(event) => event.preventDefault()}>
    <div className={styles.photoMenuHeading} title={heading}>{heading}</div>
    {page === "send" ? <>
      <MenuItem icon={<ArrowLeft size={16} />} onClick={() => setPage("actions")}>사진 작업</MenuItem>
      {sendTools.filter(({ tool }) => !tools || tools.includes(tool)).map(({ tool, label }) => <MenuItem key={tool} icon={tool === "gallery-send" ? <Send size={15} aria-hidden="true" /> : <Wrench size={15} aria-hidden="true" />}
        disabledReason={sendReason(tool)}
        onClick={() => run(() => onSend(tool))}>{label}</MenuItem>)}
    </> : page === "labels" ? <>
      <MenuItem icon={<ArrowLeft size={16} />} onClick={() => setPage("actions")}>레이블</MenuItem>
      {colors.map((color) => <MenuItem key={color} icon={<i className={styles.photoMenuSwatch} style={{ background: BRIDGE_COLOR_LABELS[color].color }} />}
        onClick={() => run(() => onColor(color))}>{BRIDGE_COLOR_LABELS[color].name}</MenuItem>)}
      <MenuItem icon={<Ban size={16} />} onClick={() => run(() => onColor(null))}>컬러 지우기</MenuItem>
      {onFileAction ? <MenuItem icon={<Ban size={16} />} onClick={() => run(onExcluded)}>{excludeLabel}</MenuItem> : null}
    </> : <>
      {context.isPhoto ? <>
        <MenuItem icon={<Maximize2 size={16} />} onClick={() => run(onOpen)}>크게 보기</MenuItem>
        <MenuItem icon={<Wrench size={16} aria-hidden="true" />} submenu onClick={() => setPage("send")}>사진 작업</MenuItem>
        <div className={styles.photoMenuRating} role="group" aria-label="별점">
          <button type="button" role="menuitem" tabIndex={-1} title="별점 지우기" aria-label="별점 지우기" onClick={() => run(() => onRating(0))}><Ban size={15} /></button>
          {stars.map((star) => <button type="button" role="menuitem" tabIndex={-1} key={star} title={`별점 ${star}점`} aria-label={`별점 ${star}점`}
            data-rated={rating !== null && rating >= star || undefined} onClick={() => run(() => onRating(star))}>
            <Star size={16} fill={rating !== null && rating >= star ? "currentColor" : "none"} />
          </button>)}
        </div>
        <MenuItem icon={<Tag size={16} />} submenu onClick={() => setPage("labels")}>레이블</MenuItem>
        {onFileAction ? <div role="separator" className={styles.photoMenuSeparator} /> : <MenuItem icon={<Ban size={16} />} onClick={() => run(onExcluded)}>{excludeLabel}</MenuItem>}
      </> : null}
      {onFileAction ? <><MenuItem icon={<PencilLine size={16} />} disabledReason={fileReason?.("rename")} onClick={() => run(() => onFileAction("rename"))}>
        {context.files.length > 1 ? "일괄 이름 바꾸기" : "이름 바꾸기"}
      </MenuItem>
      <MenuItem icon={<FolderInput size={16} />} disabledReason={fileReason?.("move")} onClick={() => run(() => onFileAction("move"))}>이동 위치…</MenuItem>
      <MenuItem icon={<Copy size={16} />} disabledReason={fileReason?.("copy")} onClick={() => run(() => onFileAction("copy"))}>복사 위치…</MenuItem>
      <div role="separator" className={styles.photoMenuSeparator} />
      <MenuItem icon={<Trash2 size={16} />} disabledReason={fileReason?.("trash")} onClick={() => run(() => onFileAction("trash"))} destructive>삭제…</MenuItem></> : null}
    </>}
  </div>, document.body);
}
