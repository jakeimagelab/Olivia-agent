"use client";

import dynamic from "next/dynamic";
import { MousePointer2, Scissors, Sparkles } from "lucide-react";
import AiPhotoSelectPanel from "./AiPhotoSelectPanel";
import type { PhotoSelectMode } from "./types";
import styles from "./PhotoWorkspace.module.css";
import { WorkspaceSubTabs } from "@/components/workspace-shell/WorkspaceSubTabs";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";
import { usePhotoStudioExecution } from "./PhotoStudioExecutionContext";

const SelectMatchWorkspace = dynamic(() => import("./SelectMatchWorkspace").then((module) => module.SelectMatchWorkspace), {
  ssr: false,
  loading: () => <div className={styles.workspaceLoading}>사진 셀렉 도구를 불러오는 중...</div>,
});
const RemotePhotoSelectWorkspace = dynamic(() => import("./RemotePhotoSelectWorkspace"), {
  ssr: false,
  loading: () => <div className={styles.workspaceLoading}>원격 사진 셀렉을 준비하는 중...</div>,
});
const PhotoTcutWorkspace = dynamic(() => import("./PhotoTcutWorkspace"), {
  ssr: false,
  loading: () => <div className={styles.workspaceLoading}>T컷 정리 도구를 불러오는 중...</div>,
});

const SELECT_TABS = [
  { mode: "ai", label: "AI 사진 셀렉", icon: Sparkles },
  { mode: "manual", label: "직접 셀렉", icon: MousePointer2 },
  { mode: "tcut", label: "T컷 정리", icon: Scissors },
] as const;

export default function PhotoSelectWorkspace({ value, onChange, onStartRawMatch, remote = false, bridgeEmbedded = false, workFolder }: {
  value: PhotoSelectMode;
  onChange: (mode: PhotoSelectMode) => void;
  onStartRawMatch: (relativePaths: string[]) => void;
  remote?: boolean;
  bridgeEmbedded?: boolean;
  workFolder?: RemoteNasSelection;
}) {
  const { currentLocalFolder, selectedJpgNames, setCurrentLocalFolder, setSelectedJpgNames } = usePhotoStudioExecution();
  if (remote && value !== "tcut") return <RemotePhotoSelectWorkspace />;

  return (
    <div>
      <WorkspaceSubTabs
        ariaLabel="사진 셀렉 방식"
        tone="light"
        value={value}
        onChange={onChange}
        items={SELECT_TABS.map(({ mode, label, icon: Icon }) => ({
          value: mode,
          label,
          icon: <Icon size={17} strokeWidth={1.8} aria-hidden="true" />,
        }))}
      />
      <div role="tabpanel" id={`photo-select-panel-${value}`} aria-labelledby={`photo-select-tab-${value}`}>
        {value === "ai" ? <AiPhotoSelectPanel initialFolder={currentLocalFolder} selectedJpgNames={selectedJpgNames} lockFolder={bridgeEmbedded} onSelectFolder={setCurrentLocalFolder} onConfirmSelection={setSelectedJpgNames} onStartRawMatch={(names, relativePaths) => { setSelectedJpgNames(names); onStartRawMatch(relativePaths); }} /> : null}
        {value === "manual" ? <SelectMatchWorkspace embedded initialView="manual" selectionOnly ratingWorkFolder={workFolder} selectedJpgNames={selectedJpgNames} onSelectionComplete={setSelectedJpgNames} /> : null}
        {value === "tcut" ? (remote ? (
          <div className={styles.workspaceLoading}>T컷 정리는 이 기기에서 작업할 때 사용할 수 있습니다.</div>
        ) : <PhotoTcutWorkspace rootDir={currentLocalFolder} />) : null}
      </div>
    </div>
  );
}
