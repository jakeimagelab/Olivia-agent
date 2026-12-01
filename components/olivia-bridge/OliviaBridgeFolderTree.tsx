"use client";

import { ChevronDown, ChevronRight, Folder, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";

import { bridgeFolderDisplayPath, listBridgeFolderChildren, type BridgeFolderTreeEntry } from "@/lib/photo-bridge/folderTree";
import styles from "./OliviaBridgeWorkspace.module.css";

type FolderTreeProps = {
  activePath: string;
  localScanId?: string;
  folderImageCounts?: Record<string, number>;
  onOpenFolder: (entry: BridgeFolderTreeEntry) => void;
};

type FolderChildrenResult = { parent: BridgeFolderTreeEntry } & (
  | { folders: BridgeFolderTreeEntry[] }
  | { error: string }
);

function FolderChildren({ parent, depth, onDisplayPath, ...tree }: FolderTreeProps & {
  parent: BridgeFolderTreeEntry;
  depth: number;
  onDisplayPath?: (entry: BridgeFolderTreeEntry, displayPath: string) => void;
}) {
  const [result, setResult] = useState<FolderChildrenResult>();
  const [attempt, setAttempt] = useState(0);
  const activeLocalScanId = parent.kind === "local" && parent.path === tree.activePath ? tree.localScanId : undefined;
  useEffect(() => {
    const controller = new AbortController();
    void listBridgeFolderChildren(parent, controller.signal).then(
      ({ folders, displayPath }) => {
        if (controller.signal.aborted) return;
        setResult((previous) => {
          if (previous?.parent !== parent || !("folders" in previous)) return { parent, folders };
          const previousFolders = new Map(previous.folders.map((folder) => [folder.path, folder]));
          return { parent, folders: folders.map((folder) => previousFolders.get(folder.path) ?? folder) };
        });
        onDisplayPath?.(parent, displayPath);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setResult({ parent, error: error instanceof Error ? error.message : "폴더를 읽지 못했습니다." });
        }
      },
    );
    return () => controller.abort();
  }, [activeLocalScanId, attempt, onDisplayPath, parent]);

  const paddingInlineStart = Math.min(depth, 6) * 12;
  if (result?.parent !== parent) {
    return <p className={styles.folderTreeStatus} style={{ paddingInlineStart }} role="status">폴더 읽는 중…</p>;
  }
  if ("error" in result) {
    return <div className={styles.folderTreeStatus} style={{ paddingInlineStart }}>
      <p role="alert">{result.error}</p>
      <button type="button" onClick={() => { setResult(undefined); setAttempt((current) => current + 1); }}>다시 시도</button>
    </div>;
  }
  if (!result.folders.length) {
    return <p className={styles.folderTreeStatus} style={{ paddingInlineStart }}>하위 폴더가 없습니다.</p>;
  }

  return <ul className={styles.folderTreeList}>
    {result.folders.map((folder) => <FolderBranch
      {...tree}
      key={folder.path}
      folder={folder}
      depth={depth}
      imageCount={parent.kind === "local" && parent.path === tree.activePath ? tree.folderImageCounts?.[folder.name] : undefined}
    />)}
  </ul>;
}

function FolderBranch({ folder, depth, imageCount, ...tree }: FolderTreeProps & {
  folder: BridgeFolderTreeEntry;
  depth: number;
  imageCount?: number;
}) {
  const [expanded, setExpanded] = useState<boolean>();
  const current = tree.activePath === folder.path;
  const open = expanded ?? (current || tree.activePath.startsWith(`${folder.path}/`));
  return <li>
    <div className={styles.folderTreeRow} style={{ paddingInlineStart: Math.min(depth, 6) * 12 }}>
      <button
        type="button"
        className={styles.folderTreeToggle}
        aria-label={`${folder.name} 하위 폴더 ${open ? "접기" : "펼치기"}`}
        aria-expanded={open}
        onClick={() => setExpanded(!open)}
      >
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      <button
        type="button"
        className={styles.folderTreeFolder}
        aria-current={current ? "location" : undefined}
        title={bridgeFolderDisplayPath(folder)}
        onClick={() => { setExpanded(true); tree.onOpenFolder(folder); }}
      >
        {open ? <FolderOpen size={15} /> : <Folder size={15} />}
        <span>{folder.name}</span>
        {imageCount !== undefined ? <b>{imageCount.toLocaleString("ko-KR")}</b> : null}
      </button>
    </div>
    {open ? <FolderChildren {...tree} parent={folder} depth={depth + 1} /> : null}
  </li>;
}

export function OliviaBridgeFolderTree({ root, onRootPath, ...tree }: FolderTreeProps & {
  root: BridgeFolderTreeEntry;
  onRootPath: (entry: BridgeFolderTreeEntry, displayPath: string) => void;
}) {
  return <div className={`${styles.folderList} ${styles.folderTree}`}>
    <small>하위 폴더</small>
    <FolderChildren {...tree} parent={root} depth={0} onDisplayPath={onRootPath} />
  </div>;
}
