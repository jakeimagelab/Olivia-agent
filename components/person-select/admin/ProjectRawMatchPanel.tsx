"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { PhotoStudioExecutionProvider } from "@/components/photo-workspace/PhotoStudioExecutionContext";
import { PhotoToolButton } from "@/components/photo-workspace/PhotoToolTheme";
import StandaloneBridgeRawMatch, { type RawMatchFilenameInput } from "@/components/photo-workspace/StandaloneBridgeRawMatch";
import photoStyles from "@/components/photo-workspace/PhotoWorkspace.module.css";
import toolTheme from "@/components/photo-workspace/PhotoToolTheme.module.css";
import type { PersonSelectRawCopySource } from "@/lib/person-select/rawCopyResult";
import type { BridgePhotoToolTarget } from "@/lib/photo-bridge/photoToolLink";
import { useProjectRawDirectory } from "./hooks/useProjectRawDirectory";
import styles from "./ProjectRawMatchPanel.module.css";

export type ProjectRawScope = {
  source: PersonSelectRawCopySource;
  paths: string[];
  /** 제출본만 볼 때 빠지는 제출 전 사진 수. */
  excludedCount: number;
};

/** 사진프로젝트의 RAW 매칭. Bridge의 RAW 매칭 화면을 그대로 쓰고 대상만 고객 선택본으로 바꾼다. */
export function ProjectRawMatchPanel({
  title, sourcePath, scope, pickedCount, reviewers, reviewerScope, onSourceChange, onReviewerScopeChange, onTransferQueued, onClose,
}: {
  title: string;
  sourcePath: string | null;
  scope: ProjectRawScope;
  pickedCount: number;
  reviewers: readonly { id: string; display_name: string; role_label: string | null }[];
  reviewerScope: string;
  onSourceChange: (source: PersonSelectRawCopySource) => void;
  onReviewerScopeChange: (scope: string) => void;
  onTransferQueued: (jobId: string) => void;
  onClose: () => void;
}) {
  const frameRef = useRef<HTMLElement>(null);
  const [filenameInput, setFilenameInput] = useState<RawMatchFilenameInput>({ active: false, text: "" });
  const { directory, resolving } = useProjectRawDirectory(sourcePath);
  // 프로젝트를 새로 읽어도 고른 사진이 같으면 미리 확인과 결과를 그대로 둔다.
  const pathKey = scope.paths.join("\n");
  const paths = useMemo(() => pathKey ? pathKey.split("\n") : [], [pathKey]);
  const target = useMemo<BridgePhotoToolTarget>(() => ({
    folderKey: "", root: null, nasPath: sourcePath ?? undefined,
    row: {
      id: "", folder_key: "", nas_path: sourcePath, local_label: title, source: "olivia", client_id: null, workflow_run_id: null,
      ratings: {}, color_labels: {}, excluded: [], updated_at: "", selected_files: paths,
      selection_state: {
        manual: [], removed: [], oliviaRatings: {}, ratingEdits: {}, oliviaColors: {}, adobeRatings: {}, adobeColors: {},
        criteria: { color: null, rating: null, view: "all" },
      },
    },
  }), [paths, sourcePath, title]);

  useEffect(() => { frameRef.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape" || event.isComposing || event.repeat) return;
      const frame = frameRef.current;
      const dialogOpen = [...document.querySelectorAll<HTMLElement>('[aria-modal="true"], dialog[open]')]
        .some((dialog) => dialog.getClientRects().length > 0);
      if (!frame || dialogOpen) return;
      event.preventDefault();
      event.stopPropagation();
      const field = event.target;
      if (field instanceof HTMLElement && frame.contains(field) && field.matches('textarea, select, input:not([type="checkbox"])')) {
        frame.focus({ preventScroll: true });
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);

  const sourceLabels: Record<PersonSelectRawCopySource, string> = {
    submitted: "최종 제출본만", current: "지금 고른 상태 (제출 전 포함)", picked: `화면에서 고른 사진 ${pickedCount.toLocaleString("ko-KR")}장`,
  };
  return <section ref={frameRef} tabIndex={-1} aria-label="RAW 매칭" className={`${toolTheme.lightTool} ${toolTheme.frame} ${styles.panel}`}>
    <PhotoStudioExecutionProvider>
      <StandaloneBridgeRawMatch
        target={target} changingJpgFolder={false} onReturn={onClose} returnLabel="프로젝트로"
        filenameInput={filenameInput} setFilenameInput={setFilenameInput}
        panelClass={`${toolTheme.lightTool} ${photoStyles.embeddedToolPanel}`}
        targetText={scope.source === "picked" ? "화면에서 고른 사진" : scope.source === "current" ? "지금 고른 상태" : "최종 제출본"}
        emptyReason={scope.source === "submitted" ? "최종 제출한 사진이 없습니다. 대상을 바꾸거나 파일명을 입력해 주세요." : "고른 사진이 없습니다. 파일명을 입력해 주세요."}
        initialRawDirectory={directory} resolvingRawDirectory={resolving} onTransferQueued={onTransferQueued}
        targetControls={(disabled) => <>
          <select className={styles.select} aria-label="매칭할 선택본" disabled={disabled} value={scope.source}
            onChange={(event) => onSourceChange(event.target.value as PersonSelectRawCopySource)}>
            {pickedCount ? <option value="picked">{sourceLabels.picked}</option> : null}
            <option value="submitted">{sourceLabels.submitted}</option>
            <option value="current">{sourceLabels.current}</option>
          </select>
          {reviewers.length && scope.source !== "picked" ? <select className={styles.select} aria-label="검토자" disabled={disabled} value={reviewerScope}
            onChange={(event) => onReviewerScopeChange(event.target.value)}>
            <option value="all">검토자 전체</option>
            {reviewers.map((reviewer) => <option key={reviewer.id} value={reviewer.id}>{reviewer.display_name}{reviewer.role_label ? ` · ${reviewer.role_label}` : ""}</option>)}
          </select> : null}
          {scope.excludedCount ? <p>제출 전 {scope.excludedCount.toLocaleString("ko-KR")}장 제외</p> : null}
        </>}>
        <header className={toolTheme.titleBar}>
          <div><strong>RAW 매칭</strong><small>{title}</small></div>
          <span className={toolTheme.titleScope}>{filenameInput.active ? "파일명 목록" : `선택 JPG ${scope.paths.length.toLocaleString("ko-KR")}장`}</span>
          <PhotoToolButton variant="cancel" className={toolTheme.returnButton} onClick={onClose}>ESC 프로젝트로</PhotoToolButton>
        </header>
      </StandaloneBridgeRawMatch>
    </PhotoStudioExecutionProvider>
  </section>;
}
