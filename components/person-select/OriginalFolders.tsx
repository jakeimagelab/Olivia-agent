"use client";

import { ChevronRight, Folder, FolderOpen, Images } from "lucide-react";
import type { PersonSelectFolderManifest } from "@/lib/person-select/imagePaging";
import styles from "./OriginalFolders.module.css";

export type FolderNavigation = {
  manifest: PersonSelectFolderManifest;
  current: string | undefined;
  onOpen: (path: string | undefined) => void;
};

// "" is the root directory. Only an explicit "all" action removes the folder filter.
export function OriginalFolders({ manifest, current, onOpen, light = false, mobile = false, showAll = true }: FolderNavigation & {
  light?: boolean;
  mobile?: boolean;
  showAll?: boolean;
}) {
  if (!manifest.folders.length) return null;
  const parts = current?.split("/").filter(Boolean) ?? [];
  const children = manifest.folders.filter((entry) => entry.parentPath === current);
  return <nav className={styles.browser} data-light={light} data-mobile={mobile} aria-label="원본 폴더 탐색">
    <div className={styles.path}>
      <button type="button" onClick={() => onOpen("")} aria-current={current === "" ? "location" : undefined}>
        <FolderOpen size={17} />원본 폴더
      </button>
      {parts.map((name, index) => {
        const path = parts.slice(0, index + 1).join("/");
        return <button type="button" key={path} onClick={() => onOpen(path)} aria-current={path === current ? "location" : undefined}>
          <ChevronRight size={14} />{name}
        </button>;
      })}
      {current === undefined && <span>전체 사진</span>}
      {showAll && current !== undefined && <button className={styles.all} type="button" onClick={() => onOpen(undefined)}>
        <Images size={15} />전체 보기
      </button>}
    </div>
    {children.length > 0 && <div className={styles.rows}>
      {children.map(({ path, totalCount, name }) => <button key={path} type="button" data-bridge-folder-path={path} title={path} onClick={() => onOpen(path)}>
        <Folder size={20} strokeWidth={1.6} /><strong>{name}</strong>
        <span>{totalCount.toLocaleString("ko-KR")}장</span><ChevronRight size={16} />
      </button>)}
    </div>}
  </nav>;
}
