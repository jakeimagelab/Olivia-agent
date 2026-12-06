"use client";

import {
  Check,
  ChevronDown,
  ChevronRight,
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

const workflowSteps = [
  ...BRIDGE_TOOL_ITEMS.filter(({ key }) => key !== "tcut" && key !== "rename"),
  { key: "retouch" as const, label: "사진 보정", icon: Palette },
];
const extraTools = BRIDGE_TOOL_ITEMS.filter(({ key }) => key === "tcut" || key === "rename");

export const OliviaBridgeActionBar = memo(function OliviaBridgeActionBar({
  rawSelectionCount,
  jpgPrepared,
  rawCompleted,
  activeToolKey,
  sceneReviewOpen,
  disabledReasonFor,
  onOpenTool,
  hasActiveFolder,
  scanReady,
  onOpenGallerySelection,
  onOpenPersonSelection,
  onOpenRetouch,
  retouchDisabledReason,
  activeRatingFilterName,
  activeColorFilterName,
  unreadableFolderCount,
  ignoredCount,
}: {
  rawSelectionCount: number;
  jpgPrepared: boolean;
  rawCompleted: boolean;
  activeToolKey?: BridgeToolKey;
  sceneReviewOpen: boolean;
  disabledReasonFor: (key: BridgeToolKey) => string | undefined;
  onOpenTool: (key: BridgeToolKey) => void;
  hasActiveFolder: boolean;
  scanReady: boolean;
  onOpenGallerySelection: () => void;
  onOpenPersonSelection: () => void;
  onOpenRetouch: () => void;
  retouchDisabledReason?: string;
  activeRatingFilterName: string | null;
  activeColorFilterName: string | null;
  unreadableFolderCount: number;
  ignoredCount: number;
}) {
  const extraMenu = useRef<HTMLDetailsElement>(null);
  const customerImportDisabled = !hasActiveFolder || !scanReady;
  const currentKey = sceneReviewOpen ? "classification"
    : workflowSteps.some(({ key }) => key === activeToolKey) ? activeToolKey
      : rawCompleted ? "resize" : rawSelectionCount ? "raw-match" : jpgPrepared ? "select" : "jpg-prep";
  const mark = [activeRatingFilterName, activeColorFilterName].filter(Boolean).join(" · ");
  const descriptions: Partial<Record<BridgeToolKey | "retouch", string>> = {
    "jpg-prep": "촬영 폴더의 JPG를 정리합니다.",
    select: "별점이나 컬러로 작업할 사진을 고릅니다.",
    "raw-match": `${mark || "별점·컬러"} ${rawSelectionCount.toLocaleString("ko-KR")}장 → 상위 폴더에서 RAW 찾아 복사`,
    resize: "전달할 사진의 크기를 조정합니다.",
    classification: "사진을 장면별로 분류합니다.",
    retouch: "현재 폴더를 사진 보정에서 엽니다.",
  };
  const runExtra = (run: () => void) => {
    if (extraMenu.current) extraMenu.current.open = false;
    run();
  };

  return <>
    <section className={styles.actionBar} aria-label="Bridge 작업 순서">
      <nav className={styles.actionTools} aria-label="작업 순서">
        {workflowSteps.map(({ key, label, icon: Icon }, index) => {
          const disabledReason = key === "retouch" ? retouchDisabledReason : disabledReasonFor(key);
          const completed = (key === "jpg-prep" && jpgPrepared) || (key === "select" && rawSelectionCount > 0) || (key === "raw-match" && rawCompleted);
          const current = currentKey === key;
          const help = disabledReason ?? descriptions[key] ?? label;
          return <div key={key} className={styles.workflowStep} data-current={current}>
            {index ? <ChevronRight className={styles.workflowSeparator} size={12} aria-hidden="true" /> : null}
            <button type="button" data-current={current} data-complete={completed} disabled={Boolean(disabledReason)}
              aria-current={current ? "step" : undefined} title={help}
              onClick={key === "retouch" ? onOpenRetouch : () => onOpenTool(key)}>
              {completed ? <Check size={14} aria-label="완료" /> : <Icon size={14} aria-hidden="true" />}
              <span>{label}{key === "select" && completed ? ` ${rawSelectionCount.toLocaleString("ko-KR")}` : ""}</span>
              {current ? <small>{help}</small> : null}
            </button>
          </div>;
        })}
      </nav>
      <details ref={extraMenu} className={styles.workflowExtra} onKeyDown={(event) => {
        if (event.key !== "Escape" || !event.currentTarget.open) return;
        event.stopPropagation();
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }}>
        <summary>기타 작업 <ChevronDown size={13} aria-hidden="true" /></summary>
        <div className={styles.workflowExtraMenu}>
          {extraTools.map(({ key, label, icon: Icon }) => {
            const reason = disabledReasonFor(key);
            return <button key={key} type="button" disabled={Boolean(reason)} title={reason}
              onClick={() => runExtra(() => onOpenTool(key))}><Icon size={14} />{label}</button>;
          })}
          <button type="button" disabled={customerImportDisabled} onClick={() => runExtra(onOpenGallerySelection)}><Users size={14} />갤러리 고객 셀렉</button>
          <button type="button" disabled={customerImportDisabled} onClick={() => runExtra(onOpenPersonSelection)}><Users size={14} />고객 선택 불러오기</button>
        </div>
      </details>
    </section>

    <footer className={styles.shortcutBar}>
      <div className={styles.shortcutHints}><span>⌘J JPG 정리 · ⌘S 사진 셀렉</span><span>M RAW 매칭 · R 리사이즈 · T T컷</span><span>드래그 영역 선택</span><span>⌘/Ctrl 클릭 추가 선택</span><span>Shift+←↑↓→ 범위 선택</span><span>⌘/Ctrl+A 전체 선택</span><span>⌘/Ctrl+B 선택 리뷰</span><span>← ↑ ↓ → 사진 이동</span><span>Space OS 창 미리보기</span><span>1–5 별점 · 0 해제</span><span>6–9 컬러 · 같은 키 해제</span><span>⌥⌘숫자 필터 · ⌥⌘A 전체 · ⌘F 검색</span><span>X 제외</span>{unreadableFolderCount ? <i>하위 폴더 {unreadableFolderCount}곳을 읽지 못함</i> : null}{ignoredCount ? <i>숨김·기타 {ignoredCount}개 제외</i> : null}</div>
    </footer>
  </>;
});
