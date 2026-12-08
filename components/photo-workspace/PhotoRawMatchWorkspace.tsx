"use client";

import dynamic from "next/dynamic";
import { HardDrive } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { SelectMatchWorkspace } from "./SelectMatchWorkspace";
import RemoteBridgeRawMatchWorkspace from "./RemoteBridgeRawMatchWorkspace";
import type { BridgeJpgFile } from "@/lib/photo-bridge/bridgeFiles";
import { linkedNasRawSearchFolder, type BridgeNasToolSource } from "@/lib/photo-bridge/nasFolderLink";
import { resolveBridgeSelectedIdsByName } from "@/lib/photo-bridge/selectionProjection";
import {
  DEFAULT_RAW_MATCH_CRITERIA,
  normalizeRawMatchCriteria,
  resolveBridgeRawMatchTargets,
  type BridgeRawMatchTargetMode,
} from "@/lib/photo-bridge/rawMatchDelivery";
import { normalizePhotoToolSelectionKey } from "@/lib/photo-bridge/toolLinkage";
import { CAMERA_JPG_EXTENSIONS } from "@/lib/photo/extensions";
import type { RemoteNasSelection } from "@/lib/remote-nas/types";
import { readNasRawMatchPreference, writeNasRawMatchPreference } from "@/lib/selectMatch/nasRawMatchPreference";
import { usePhotoStudioExecution } from "./PhotoStudioExecutionContext";

const PhotoSourcePicker = dynamic(() => import("@/components/photo-classifier/PhotoSourcePicker"), { ssr: false });

const noticeStyle = { marginBottom: 14, border: "1px solid var(--tool-line)", borderRadius: 9, padding: "10px 12px", background: "var(--tool-selected)", color: "var(--tool-text)", fontSize: 11.5, lineHeight: 1.6 };

type Props = {
  selectedJpgNames: readonly string[];
  bridgeJpgs?: readonly BridgeJpgFile[];
  bridgeJpgRoot?: FileSystemDirectoryHandle;
  bridgeLinked?: boolean;
  bridgeTargetMode?: BridgeRawMatchTargetMode;
  sourceFolder?: RemoteNasSelection | null;
  linkedNasSource?: BridgeNasToolSource;
};

function BridgeRawMatch({
  selectedJpgNames,
  bridgeJpgs = [],
  bridgeTargetMode = "criteria",
  linkedNasSource,
  folderIdentity,
  onUseLocal,
}: Props & { folderIdentity: string; onUseLocal?: () => void }) {
  const { jpgRatingsByName, jpgColorLabelsByName, workerPresence } = usePhotoStudioExecution();
  const [selection, setSelection] = useState<RemoteNasSelection | null>(() => linkedNasSource ? linkedNasRawSearchFolder(linkedNasSource.selection) : null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [criteria, setCriteria] = useState(DEFAULT_RAW_MATCH_CRITERIA);

  useEffect(() => {
    if (!linkedNasSource) {
      const saved = readNasRawMatchPreference(localStorage, folderIdentity);
      setSelection(saved);
      setPickerOpen(!saved);
    }
    try {
      setCriteria(normalizeRawMatchCriteria(JSON.parse(localStorage.getItem(`olivia-raw-match-criteria:${folderIdentity || "current-folder"}`) ?? "null")));
    } catch {
      setCriteria(DEFAULT_RAW_MATCH_CRITERIA);
    }
  }, [folderIdentity, linkedNasSource]);

  const selectedJpgs = useMemo(() => {
    const names = linkedNasSource ? bridgeJpgs.map((photo) => photo.relativePath) : selectedJpgNames;
    const targetKeys = resolveBridgeRawMatchTargets({
      mode: bridgeTargetMode,
      names,
      ratingsByName: jpgRatingsByName,
      colorsByName: jpgColorLabelsByName,
      criteria,
    });
    if (linkedNasSource) return bridgeJpgs.filter((photo) => targetKeys.has(normalizePhotoToolSelectionKey(photo.relativePath)));
    const targetNames = selectedJpgNames.filter((name) => targetKeys.has(normalizePhotoToolSelectionKey(name)));
    const ids = resolveBridgeSelectedIdsByName(bridgeJpgs, targetNames);
    const known = bridgeJpgs.filter((jpg) => ids.has(jpg.id));
    const knownKeys = new Set(known.flatMap((jpg) => [jpg.relativePath, jpg.name].map(normalizePhotoToolSelectionKey)));
    const fromNames = targetNames.flatMap((targetName) => {
      const key = normalizePhotoToolSelectionKey(targetName);
      if (knownKeys.has(key)) return [];
      knownKeys.add(key);
      const relativePath = targetName.replaceAll("\\", "/");
      const leaf = relativePath.split("/").at(-1) ?? relativePath;
      const hasJpgExtension = CAMERA_JPG_EXTENSIONS.has(leaf.split(".").at(-1)?.toLowerCase() ?? "");
      return [{ name: hasJpgExtension ? leaf : `${leaf}.JPG`, relativePath, size: 0 }];
    });
    return [...known, ...fromNames];
  }, [bridgeJpgs, bridgeTargetMode, criteria, jpgColorLabelsByName, jpgRatingsByName, linkedNasSource, selectedJpgNames]);

  const pickerDisabledReason = workerPresence.online === false
    ? "Mac Studio가 꺼져 있어요"
    : workerPresence.online === null
      ? "Mac Studio 연결 상태를 확인하고 있어요."
      : undefined;

  return (
    <>
      <div style={noticeStyle}>
        {linkedNasSource || bridgeTargetMode === "active-selection" ? "Bridge에서 고른 작업 대상" : "사진 셀렉에서 확정한 JPG"}{" "}
        <strong style={{ color: "var(--tool-accent)" }}>{selectedJpgs.length.toLocaleString("ko-KR")}장</strong>을 매칭 대상으로 불러왔습니다.
      </div>
      {pickerDisabledReason && onUseLocal ? <div style={{ padding: "0 16px 14px" }}>
        <button type="button" className="btn-run" onClick={onUseLocal}>이 Mac에서 RAW 매칭</button>
      </div> : null}
      {selection ? (
        <RemoteBridgeRawMatchWorkspace
          key={selection.path}
          remoteSelection={selection}
          selectedJpgs={selectedJpgs}
          rawOnly
          linkedJpgSourcePath={linkedNasSource?.selection.path}
          onChangeFolder={() => setPickerOpen(true)}
        />
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, padding: 16 }}>
          <button type="button" className="btn-run" disabled={Boolean(pickerDisabledReason)} onClick={() => setPickerOpen(true)}>
            <HardDrive size={16} aria-hidden="true" /> RAW 폴더 선택
          </button>
          {pickerDisabledReason ? <span role="status" style={{ color: "var(--tool-run)", fontSize: 12 }}>{pickerDisabledReason}</span> : null}
        </div>
      )}
      {pickerOpen && !pickerDisabledReason ? (
        <PhotoSourcePicker
          purpose="raw-match"
          onCancel={() => setPickerOpen(false)}
          onSelectRemote={(next) => {
            setPickerOpen(false);
            setSelection(next);
            writeNasRawMatchPreference(localStorage, folderIdentity, next);
          }}
        />
      ) : null}
    </>
  );
}

export default function PhotoRawMatchWorkspace(props: Props) {
  const { currentLocalFolder, rawMatchFolderPath, workerPresence } = usePhotoStudioExecution();
  const canUseLocal = Boolean(currentLocalFolder && (!props.sourceFolder || props.linkedNasSource));
  const [matchOnThisMac, setMatchOnThisMac] = useState(() => canUseLocal && workerPresence.online !== true);
  if (props.bridgeLinked) {
    const folderIdentity = props.sourceFolder?.path || rawMatchFolderPath || currentLocalFolder?.name || "";
    if (canUseLocal && matchOnThisMac) return <SelectMatchWorkspace
      key={folderIdentity}
      embedded
      bridgeLinked
      rawMatchOnThisMac
      bridgeJpgRoot={props.bridgeJpgRoot}
      bridgeTargetMode={props.bridgeTargetMode}
      initialView="raw"
      selectedJpgNames={props.selectedJpgNames}
    />;
    return <BridgeRawMatch
      key={folderIdentity}
      {...props}
      folderIdentity={folderIdentity}
      onUseLocal={canUseLocal ? () => setMatchOnThisMac(true) : undefined}
    />;
  }

  return (
    <div>
      <div style={noticeStyle}>
        {props.selectedJpgNames.length ? (
          <>사진 셀렉에서 확정한 JPG <strong style={{ color: "var(--tool-accent)" }}>{props.selectedJpgNames.length.toLocaleString("ko-KR")}장</strong>을 매칭 대상으로 불러왔습니다.</>
        ) : (
          <>사진 셀렉을 거치지 않아도 됩니다. 아래에서 매칭할 JPG 폴더·파일명 목록을 직접 지정하세요.</>
        )}
      </div>
      <SelectMatchWorkspace embedded initialView="raw" selectedJpgNames={props.selectedJpgNames} />
    </div>
  );
}
