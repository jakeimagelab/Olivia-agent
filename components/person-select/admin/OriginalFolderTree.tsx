"use client";

import { ChevronDown, ChevronRight, Folder, FolderOpen } from "lucide-react";
import { useState } from "react";
import type { PersonSelectFolderManifest } from "@/lib/person-select/imagePaging";
import bridge from "@/components/olivia-bridge/OliviaBridgeWorkspace.module.css";

type Props = {
  manifest: PersonSelectFolderManifest;
  current: string | undefined;
  onSelect: (path: string | undefined) => void;
};

export function OriginalFolderTree({ manifest, current, onSelect }: Props) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const { folders, totalCount, rootPhotoCount } = manifest;
  function toggle(path: string) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  }
  function row(path: string | undefined, name: string, count: number, depth: number, hasChildren = false) {
    const active = current === path;
    const open = hasChildren && !collapsed.has(path!);
    return <div key={path ?? "/"} className={bridge.folderTreeRow} style={{ paddingInlineStart: Math.min(depth, 6) * 12 }}>
      {hasChildren ? <button type="button" className={bridge.folderTreeToggle} aria-expanded={open}
        aria-label={`${path} 하위 폴더 ${open ? "접기" : "펼치기"}`} onClick={() => toggle(path!)}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button> : <span />}
      <button type="button" className={bridge.folderTreeFolder} title={path || name}
        aria-current={active ? "location" : undefined} onClick={() => {
          if (hasChildren && !open) toggle(path!);
          onSelect(path);
        }}>
        {active || open ? <FolderOpen size={15} /> : <Folder size={15} />}
        <span>{name}</span><b>{count.toLocaleString()}장</b>
      </button>
    </div>;
  }
  let hiddenBelow = Infinity;
  return <nav className={bridge.folderTree} aria-label="원본 폴더">
    {row(undefined, "원본 전체", totalCount, 0)}
    {rootPhotoCount > 0 && row("", "최상위 사진", rootPhotoCount, 0)}
    {folders.map((folder, index) => {
      if (folder.depth > hiddenBelow) return null;
      hiddenBelow = collapsed.has(folder.path) ? folder.depth : Infinity;
      return row(folder.path, folder.name, folder.totalCount, folder.depth, folders[index + 1]?.parentPath === folder.path);
    })}
  </nav>;
}
