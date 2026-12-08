"use client";

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState } from "react";
import { WorkPanel } from "@/components/workspace-shell/WorkPanel";
import { OliviaBridgeRawCopy } from "@/components/olivia-bridge/OliviaBridgeRawCopy";
import { PhotoStudioExecutionProvider, usePhotoStudioExecution } from "@/components/photo-workspace/PhotoStudioExecutionContext";
import { queryBridgeFolderTrailPermission, readBridgeFolderHandle, requestBridgeFolderTrailPermission } from "@/lib/photo-bridge/recentFolder";
import { takeChatJpgPreparation } from "@/lib/photo-bridge/chatJpgPreparation";
import { normalizeBridgeSelectionKey, nasBridgeSelectionKey, type BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import { prepareStandaloneRawCopy } from "@/lib/photo-bridge/standaloneRawCopy";
import { takeStandaloneBridgePlan } from "@/lib/photo-bridge/photoToolHandoff";
import { resolveBridgeStandaloneTool, type BridgePhotoToolTarget, type BridgeStandaloneTool } from "@/lib/photo-bridge/photoToolLink";
import { REMOTE_NAS_ROOT_NAME } from "@/lib/remote-nas/types";
import styles from "./PhotoWorkspace.module.css";
import toolTheme from "./PhotoToolTheme.module.css";

const JpgPrep = dynamic(() => import("./PhotoJpgPrepWorkspace"), { ssr: false });
const Resize = dynamic(() => import("./PhotoResizeWorkspace"), { ssr: false });
const Rename = dynamic(() => import("./PhotoRenameWorkspace"), { ssr: false });
const Tcut = dynamic(() => import("./PhotoTcutWorkspace"), { ssr: false });
const Retouch = dynamic(() => import("./StandaloneBridgeRetouch"), { ssr: false });
const GallerySend = dynamic(() => import("./StandaloneBridgeGallerySend"), { ssr: false });
const CustomerImport = dynamic(() => import("./StandaloneBridgeCustomerImport"), { ssr: false });
const Sorting = dynamic(() => import("@/components/photo-classifier/PhotoSortingWorkspace"), { ssr: false });

const toolTitles: Record<BridgeStandaloneTool, string> = {
  "jpg-prep": "JPG 정리", "raw-match": "RAW 매칭", resize: "리사이즈", rename: "이름변경",
  tcut: "T컷 정리", classification: "사진 분류", retouch: "사진 보정",
  "gallery-send": "고객 셀렉 갤러리로 보내기", "customer-import": "고객 선택 불러오기",
};

const noAction = () => undefined;

function normalizeFolderInput(value: string) {
  return value.startsWith("nas:") || value.startsWith("local:") ? normalizeBridgeSelectionKey(value) : nasBridgeSelectionKey(value);
}

export function StandaloneBridgePhotoTool({ href, onReturn }: { href: string; onReturn: () => void }) {
  const route = useMemo(() => new URL(href, "https://olivia.local"), [href]);
  const tool = resolveBridgeStandaloneTool(route.pathname.split("/").at(-1) ?? "");
  if (!tool) return null;
  return <PhotoStudioExecutionProvider key={href}><ToolSurface route={route} tool={tool} onReturn={onReturn} /></PhotoStudioExecutionProvider>;
}

function ToolSurface({ route, tool, onReturn }: { route: URL; tool: BridgeStandaloneTool; onReturn: () => void }) {
  const { setCurrentLocalFolder, setRawMatchFolderPath, setSelectedJpgNames, setExecutionMode, stageBridgeClassificationPlan } = usePhotoStudioExecution();
  const [target, setTarget] = useState<BridgePhotoToolTarget | null>(null);
  const [error, setError] = useState("");
  const [jpgPrepAccess, setJpgPrepAccess] = useState<"manual" | "required" | "authorized">("manual");
  const folder = route.searchParams.get("folder");
  const id = route.searchParams.get("selection");
  const local = route.searchParams.get("local");
  const handoff = route.searchParams.get("handoff");
  const whole = route.searchParams.get("whole") === "1";

  useEffect(() => {
    const abort = new AbortController();
    const resolve = async () => {
      if (!folder) throw new Error("Bridge 작업 폴더를 지정해 주세요.");
      const folderKey = normalizeFolderInput(folder);
      const localKey = local ? normalizeBridgeSelectionKey(local) : folderKey;
      const localMatch = /^local:([^/]+)\/(.+)$/u.exec(localKey);
      const response = await fetch(`/api/bridge/selections?folderKey=${encodeURIComponent(folderKey)}`,
        { cache: "no-store", signal: abort.signal });
      const body = await response.json().catch(() => null) as { selection?: BridgeSelectionRow | null; error?: string } | null;
      if (!response.ok) throw new Error(body?.error ?? "저장한 셀렉을 불러오지 못했습니다.");
      const row = body?.selection ?? null;
      if (id && row?.id !== id) throw new Error("작업 폴더와 셀렉 목록이 일치하지 않습니다.");
      const root = localMatch && tool !== "raw-match" ? await readBridgeFolderHandle(localMatch[1]).catch(() => null) : null;
      const nasPath = row?.nas_path ?? (folderKey.startsWith("nas:") ? folderKey.slice(4) : undefined);
      const localPath = localMatch?.[2];
      const plan = handoff ? await takeStandaloneBridgePlan(handoff) : undefined;
      const writeAccess = tool === "jpg-prep" && root && route.searchParams.has("run")
        ? await queryBridgeFolderTrailPermission([{ name: root.name, handle: root }]).catch(() => "denied")
        : null;
      if (abort.signal.aborted) return;
      if (writeAccess && takeChatJpgPreparation(route)) {
        setJpgPrepAccess(writeAccess === "granted" ? "authorized" : "required");
      }
      const directory = plan?.directory ?? root;
      setCurrentLocalFolder(directory);
      setRawMatchFolderPath(localPath || nasPath || folderKey);
      setSelectedJpgNames(whole ? [] : row?.selected_files ?? []);
      setExecutionMode(localPath ? "LOCAL_DIRECT" : "REMOTE_WORKER");
      if (plan) stageBridgeClassificationPlan(plan);
      setTarget({ folderKey, row, root: directory, nasPath: nasPath ?? undefined, localPath });
    };
    void resolve().catch((cause: unknown) => {
      if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : "사진 도구를 준비하지 못했습니다.");
    });
    return () => abort.abort();
  }, [folder, handoff, id, local, route, setCurrentLocalFolder, setExecutionMode, setRawMatchFolderPath, setSelectedJpgNames, stageBridgeClassificationPlan, tool, whole]);

  const confirmFolderAccess = async () => {
    if (!target?.root) return;
    const access = await requestBridgeFolderTrailPermission([{ name: target.root.name, handle: target.root }], "readwrite").catch(() => "denied");
    if (access === "granted") {
      if (jpgPrepAccess === "required") setJpgPrepAccess("authorized");
      setError("");
    } else setError("폴더에 읽기·쓰기 접근을 허용해 주세요.");
  };

  const remote = target?.nasPath && !target.localPath ? {
    path: target.nasPath, displayPath: target.row?.local_label ?? target.nasPath, rootName: REMOTE_NAS_ROOT_NAME,
  } : undefined;
  const usesLocalHandle = tool === "resize" || tool === "rename" || tool === "tcut"
    || (tool === "jpg-prep" || tool === "classification") && Boolean(target?.localPath);
  const selectedPaths = whole ? undefined : target?.row?.selected_files;
  const showScope = tool === "resize" || tool === "rename" || tool === "tcut";

  return <WorkPanel tone="light" className={`${toolTheme.lightTool} ${styles.embeddedToolPanel}`}>
    <header className={toolTheme.titleBar}>
      <div><strong>{toolTitles[tool]}</strong><small>{target?.row?.local_label ?? target?.localPath ?? target?.nasPath}</small></div>
      <span className={toolTheme.titleScope}>{whole ? "폴더 전체" : selectedPaths ? `선택 JPG ${selectedPaths.length.toLocaleString("ko-KR")}장` : ""}</span>
      <button type="button" className={toolTheme.returnButton} onClick={onReturn}>ESC Bridge로</button>
    </header>
    {error ? <div className={styles.workspaceLoading} role="alert">{error}</div> : null}
    {!target && !error ? <div className={styles.workspaceLoading} role="status">작업 폴더와 셀렉을 불러오고 있습니다.</div> : null}
    {target && usesLocalHandle && !target.root ? <div className={styles.workspaceLoading} role="status">이 작업은 로컬 파일 접근이 필요합니다. 이 Mac에서 폴더에 접근할 수 있게 한 뒤 Bridge에서 다시 열어 주세요.</div> : null}
    {target && (!usesLocalHandle || target.root) ? <>
      {tool === "raw-match" ? <StandaloneRawCopy target={target} whole={whole} localKey={local} /> : null}
      {tool === "jpg-prep" ? <>
        {jpgPrepAccess === "required" ? <button type="button" className={styles.secondaryButton} onClick={() => void confirmFolderAccess()}>JPG 정리 폴더 접근 허용</button> : null}
        <JpgPrep
          bridgeEmbedded initialRemoteSelection={remote}
          previewOnOpen={jpgPrepAccess !== "required" && route.searchParams.has("run")}
          autoRunFolderKey={jpgPrepAccess === "authorized" ? target.folderKey : undefined}
          onOpenPhotoSelect={onReturn}
        />
      </> : null}
      {tool === "retouch" ? <Retouch target={target} whole={whole} /> : null}
      {tool === "gallery-send" ? <GallerySend target={target} whole={whole} /> : null}
      {tool === "customer-import" ? <CustomerImport target={target} whole={whole} /> : null}
      {tool === "classification" ? <Sorting mode="embedded" initialRemoteSelection={remote}
        clientId={target.row?.client_id ?? undefined} workflowRunId={target.row?.workflow_run_id ?? undefined} /> : null}
      {showScope && !whole && !selectedPaths?.length ? <div className={styles.workspaceLoading} role="status">고른 사진이 없습니다. Bridge에서 작업할 사진을 골라 주세요.</div> : null}
      {showScope && (whole || selectedPaths?.length) ? <>
        <button type="button" className={styles.secondaryButton} onClick={() => void confirmFolderAccess()}>폴더 접근 허용</button>
        {tool === "resize" ? <Resize selectedPaths={selectedPaths} /> : null}
        {tool === "rename" ? <Rename rootDir={target.root} selectedPaths={selectedPaths} /> : null}
        {tool === "tcut" ? <Tcut rootDir={target.root} selectedPaths={selectedPaths} /> : null}
      </> : null}
    </> : null}
  </WorkPanel>;
}

function StandaloneRawCopy({ target, whole, localKey }: { target: BridgePhotoToolTarget; whole: boolean; localKey: string | null }) {
  const path = target.localPath || target.nasPath;
  const count = whole ? target.row?.selection_state.fileCount : target.row?.selected_files.length;
  if (!path || (!whole && !count)) return <div className={styles.workspaceLoading} role="status">Bridge에서 별점·컬러로 RAW 매칭할 사진을 골라 주세요.</div>;
  return <OliviaBridgeRawCopy
    draft={{ source: { kind: target.localPath ? "local" : "nas", path, folderName: path.split("/").at(-1)!, displayPath: target.row?.local_label ?? path }, photos: [] }}
    selectedCount={count} onComplete={noAction}
    prepare={async () => {
      const key = localKey || target.folderKey;
      const localId = /^local:([^/]+)\//u.exec(key)?.[1];
      const root = localId && whole ? await readBridgeFolderHandle(localId) : null;
      return prepareStandaloneRawCopy({ selection: target.row, root, localPath: target.localPath, nasPath: target.nasPath, whole });
    }}
  />;
}
