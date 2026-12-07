"use client";

import { ChevronDown, ChevronRight, Folder, FolderOpen, Star } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef } from "react";

import type { BridgeFolderCatalog } from "@/components/olivia-bridge/useOliviaBridgeFolderCatalog";
import { bridgeFolderDisplayPath, bridgeFolderKey, type BridgeFolderTreeEntry } from "@/lib/photo-bridge/folderTree";
import styles from "./OliviaBridgeWorkspace.module.css";

export type FolderTreeProps = {
  activePath: string;
  selectedPath?: string;
  catalog: BridgeFolderCatalog;
  expanded: Readonly<Record<string, boolean>>;
  folderImageCounts: Record<string, Record<string, number>>;
  folderTotals: Record<string, number>;
  countExpandedFolder: (folder: BridgeFolderTreeEntry) => void;
  onFolderExpanded: (path: string, open: boolean) => void;
  onOpenFolder: (entry: BridgeFolderTreeEntry) => void;
  isFavorite: (entry: BridgeFolderTreeEntry) => boolean;
  onToggleFavorite: (entry: BridgeFolderTreeEntry) => void;
};

export function BridgeFolderReadFailure({ onRetry }: { onRetry: () => void }) {
  return <div className={styles.folderReadFailure} role="alert">
    <span>폴더를 읽지 못했습니다. 연결을 확인하고 다시 시도해 주세요.</span>
    <button type="button" onClick={onRetry}>다시 시도</button>
  </div>;
}

function FolderChildren({ parent, depth, ...tree }: FolderTreeProps & {
  parent: BridgeFolderTreeEntry;
  depth: number;
}) {
  const { loadChildren, listings } = tree.catalog;
  const key = bridgeFolderKey(parent);
  const result = listings[key];
  useEffect(() => {
    loadChildren(parent);
  }, [loadChildren, parent]);

  const paddingInlineStart = Math.min(depth, 6) * 12;
  if (!result?.folders && !result?.error) {
    return <p className={styles.folderTreeStatus} style={{ paddingInlineStart }} role="status">폴더 읽는 중…</p>;
  }
  return <>
    {result?.folders?.length ? <ul className={styles.folderTreeList}>
      {result.folders.map((folder) => <FolderBranch
        {...tree}
        key={folder.path}
        folder={folder}
        depth={depth}
        imageCount={tree.folderImageCounts[key]?.[folder.name] ?? tree.folderTotals[bridgeFolderKey(folder)]}
      />)}
    </ul> : !result?.error ? <p className={styles.folderTreeStatus} style={{ paddingInlineStart }}>하위 폴더가 없습니다.</p> : null}
    {result?.error ? <div className={styles.folderTreeStatus} style={{ paddingInlineStart }}>
      <BridgeFolderReadFailure onRetry={() => loadChildren(parent, true)} />
    </div> : null}
  </>;
}

function FolderBranch({ folder, depth, imageCount, ...tree }: FolderTreeProps & {
  folder: BridgeFolderTreeEntry;
  depth: number;
  imageCount?: number;
}) {
  const current = tree.activePath === folder.path;
  const selected = tree.selectedPath === folder.path;
  const open = tree.expanded[folder.path] ?? (current || tree.activePath.startsWith(`${folder.path}/`));
  const rowRef = useRef<HTMLDivElement>(null);
  const descriptionId = useId();

  useLayoutEffect(() => {
    if (!current && !selected) return;
    const row = rowRef.current;
    const scroll = row?.closest<HTMLElement>(`.${styles.folderPanelScroll}`);
    if (!row || !scroll || !scroll.clientHeight) return;
    const rowBounds = row.getBoundingClientRect();
    const bounds = scroll.getBoundingClientRect();
    if (rowBounds.top < bounds.top) scroll.scrollTop -= bounds.top - rowBounds.top;
    else if (rowBounds.bottom > bounds.bottom) scroll.scrollTop += rowBounds.bottom - bounds.bottom;
  }, [current, selected]);

  return <li>
    <div ref={rowRef} className={styles.folderTreeRow} style={{ paddingInlineStart: Math.min(depth, 6) * 12 }}>
      <button
        type="button"
        className={styles.folderTreeToggle}
        aria-label={`${folder.name} 하위 폴더 ${open ? "접기" : "펼치기"}`}
        aria-expanded={open}
        onClick={() => {
          tree.onFolderExpanded(folder.path, !open);
          if (!open && imageCount === undefined) tree.countExpandedFolder(folder);
        }}
      >
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      <button
        type="button"
        className={styles.folderTreeFolder}
        aria-current={current ? "location" : undefined}
        data-selected={selected || undefined}
        aria-describedby={selected ? descriptionId : undefined}
        title={bridgeFolderDisplayPath(folder)}
        onClick={() => { tree.onFolderExpanded(folder.path, true); tree.onOpenFolder(folder); }}
      >
        {open ? <FolderOpen size={15} /> : <Folder size={15} />}
        <span>{folder.name}</span>
        {imageCount !== undefined ? <b>{imageCount.toLocaleString("ko-KR")}</b> : null}
      </button>
      <button type="button" className={styles.navigatorStar} aria-pressed={tree.isFavorite(folder)} aria-label={`${folder.name} 즐겨찾기`} onClick={() => tree.onToggleFavorite(folder)}><Star size={13} /></button>
      {selected ? <span id={descriptionId} hidden>이전에 연 폴더</span> : null}
    </div>
    {open ? <FolderChildren {...tree} parent={folder} depth={depth + 1} /> : null}
  </li>;
}

export function OliviaBridgeFolderTree({ root, ...tree }: FolderTreeProps & {
  root: BridgeFolderTreeEntry;
}) {
  return <div className={`${styles.folderList} ${styles.folderTree}`}>
    <FolderChildren {...tree} parent={root} depth={0} />
  </div>;
}
