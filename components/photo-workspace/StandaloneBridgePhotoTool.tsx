"use client";

import dynamic from "next/dynamic";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { WorkPanel } from "@/components/workspace-shell/WorkPanel";
import { OliviaBridgeRawCopy } from "@/components/olivia-bridge/OliviaBridgeRawCopy";
import { PhotoStudioExecutionProvider, usePhotoStudioExecution } from "@/components/photo-workspace/PhotoStudioExecutionContext";
import { queryBridgeFolderTrailPermission, readBridgeFolderHandle, requestBridgeFolderTrailPermission } from "@/lib/photo-bridge/recentFolder";
import { readBridgeChatTask, type BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import { useBackgroundJobsStore } from "@/lib/store/useBackgroundJobsStore";
import { reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import { bridgeLocalShootingRoot, readLocalChatScope } from "@/lib/photo-bridge/chatPhotoLocalScope";
import { photoToolFolderPermission, usePhotoToolFolderDrop } from "./usePhotoToolFolderDrop";
import { findOpenPhotoTool, registerOpenPhotoTool, type JpgPrepCommandSlot } from "@/lib/photo-bridge/openPhotoTool";
import { PhotoToolProgressTarget } from "./usePhotoToolProgress";
import { usePhotoFolderPicker } from "@/lib/photo/useFolderPicker";
import { takeChatJpgPreparation } from "@/lib/photo-bridge/chatJpgPreparation";
import { normalizeBridgeSelectionPath, normalizeBridgeSelectionKey, nasBridgeSelectionKey, type BridgeSelectionRow } from "@/lib/photo-bridge/sharedSelection";
import { prepareStandaloneRawCopy } from "@/lib/photo-bridge/standaloneRawCopy";
import { takeStandaloneBridgePlan } from "@/lib/photo-bridge/photoToolHandoff";
import { BRIDGE_STANDALONE_TOOL_TITLES, bridgeStandaloneToolFromHref, type BridgePhotoToolTarget, type BridgeStandaloneTool } from "@/lib/photo-bridge/photoToolLink";
import { REMOTE_NAS_ROOT_NAME } from "@/lib/remote-nas/types";
import type { JpgPrepPlan } from "@/lib/photo-workspace/jpgPrep";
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

const noAction = () => undefined;

function normalizeFolderInput(value: string) {
  return value.startsWith("nas:") || value.startsWith("local:") ? normalizeBridgeSelectionKey(value) : nasBridgeSelectionKey(value);
}

export function StandaloneBridgePhotoTool({ href, onReturn }: { href: string; onReturn: () => void }) {
  const route = useMemo(() => new URL(href, "https://olivia.local"), [href]);
  const tool = bridgeStandaloneToolFromHref(href);
  if (!tool) return null;
  return <StandaloneToolControl key={href} href={href} route={route} tool={tool} onReturn={onReturn} />;
}

function StandaloneToolControl({ href, route, tool, onReturn }: { href: string; route: URL; tool: BridgeStandaloneTool; onReturn: () => void }) {
  const drop = usePhotoToolFolderDrop(tool, href);
  return <PhotoStudioExecutionProvider key={drop.target?.revision ?? href}>
    <ToolSurface route={route} tool={tool} onReturn={onReturn} drop={drop} />
  </PhotoStudioExecutionProvider>;
}

function withChatScope(row: BridgeSelectionRow | null, chat: BridgeChatTaskHandoff, paths: string[], sizes: Record<string, number>): BridgeSelectionRow {
  return {
    ...(row ?? {
      id: "", folder_key: chat.folderKey, nas_path: chat.nasPath ?? null,
      local_label: chat.localKey?.split("/").at(-1) ?? chat.nasPath?.split("/").at(-1) ?? "",
      source: "adobe", ratings: {}, color_labels: {}, excluded: [], updated_at: "",
    }),
    client_id: chat.clientId ?? row?.client_id ?? null, workflow_run_id: chat.workflowRunId ?? row?.workflow_run_id ?? null,
    selected_files: paths,
    selection_state: {
      manual: [], removed: [], oliviaRatings: {}, ratingEdits: {}, oliviaColors: {}, adobeRatings: {}, adobeColors: {},
      criteria: { color: null, rating: null, view: "all" },
      ...row?.selection_state, selectedSizes: sizes, fileCount: chat.count ?? row?.selection_state.fileCount,
    },
  };
}

function ToolSurface({ route, tool, onReturn, drop }: {
  route: URL; tool: BridgeStandaloneTool; onReturn: () => void; drop: ReturnType<typeof usePhotoToolFolderDrop>;
}) {
  const { setCurrentLocalFolder, setRawMatchFolderPath, setSelectedJpgNames, setExecutionMode, stageBridgeClassificationPlan } = usePhotoStudioExecution();
  const window = useContext(PhotoToolProgressTarget);
  const [sessionId] = useState(() => crypto.randomUUID());
  const jpgCommand = useRef<JpgPrepCommandSlot>({ current: null }).current;
  const [target, setTarget] = useState<BridgePhotoToolTarget | null>(null);
  const [error, setError] = useState("");
  const [preparedPaths, setPreparedPaths] = useState<string[]>();
  const dropped = drop.target?.target;
  const chat = useMemo(() => dropped ? undefined : readBridgeChatTask(route), [dropped, route]);
  const [canAutostart, setCanAutostart] = useState(false);
  const [checkedScope, setCheckedScope] = useState<{ paths: string[]; sizes: Record<string, number> }>();
  const { pick, supported } = usePhotoFolderPicker();
  const requiresLocalHandle = tool === "resize" || tool === "rename" || tool === "tcut"
    || Boolean(chat?.localKey) && (tool === "raw-match" || tool === "classification" || tool === "gallery-send" || tool === "retouch");
  const [jpgPrepAccess, setJpgPrepAccess] = useState<"manual" | "required" | "authorized">("manual");
  const folder = route.searchParams.get("folder");
  const id = route.searchParams.get("selection");
  const local = chat?.localKey ?? route.searchParams.get("local");
  const handoff = route.searchParams.get("handoff");
  const whole = dropped ? tool !== "raw-match" : route.searchParams.get("whole") === "1";
  const previewOnOpen = !dropped && route.searchParams.has("run");

  useEffect(() => {
    const abort = new AbortController();
    const resolve = async () => {
      if (dropped) {
        setCurrentLocalFolder(dropped.root);
        setRawMatchFolderPath(dropped.localPath ?? dropped.folderKey);
        setSelectedJpgNames(whole ? [] : dropped.row?.selected_files ?? []);
        setExecutionMode("LOCAL_DIRECT");
        setTarget(dropped);
        const previous = readBridgeChatTask(route);
        if (previous) {
          const progress = useBackgroundJobsStore.getState().jobs[previous.id];
          if (!progress) reportBridgeChatJob(previous, "cancelled", "기능 창에서 새 폴더를 열어 채팅 작업을 취소했습니다.");
        }
        return;
      }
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
      if (chat?.updatedAt && row?.updated_at !== chat.updatedAt) throw new Error("확인한 뒤 Bridge 셀렉이 바뀌었습니다. 채팅에서 작업을 다시 요청해 주세요.");
      const sourceRoot = chat?.sourceTool && chat.sourceTool.folderKey === folderKey && chat.sourceTool.localKey === localKey
        ? findOpenPhotoTool(chat.sourceTool)?.root : null;
      const savedRoot = sourceRoot ?? (localMatch && (tool !== "raw-match" || chat) ? await readBridgeFolderHandle(localMatch[1]).catch(() => null) : null);
      const root = chat && tool === "jpg-prep" && savedRoot ? await bridgeLocalShootingRoot(savedRoot) : savedRoot;
      const nasPath = chat?.nasPath ?? row?.nas_path ?? (folderKey.startsWith("nas:") ? folderKey.slice(4) : undefined);
      const localPath = localMatch?.[2];
      const plan = handoff ? await takeStandaloneBridgePlan(handoff) : undefined;
      const checksWriteAccess = tool === "jpg-prep" || tool === "rename" || tool === "resize" || tool === "classification";
      const writeAccess = root && (chat || tool === "jpg-prep" && route.searchParams.has("run"))
        ? await queryBridgeFolderTrailPermission([{ name: root.name, handle: root }], checksWriteAccess ? "readwrite" : "read").catch(() => "denied")
        : null;
      if (abort.signal.aborted) return;
      if (writeAccess && takeChatJpgPreparation(route)) {
        setJpgPrepAccess(writeAccess === "granted" ? "authorized" : "required");
      }
      const directory = plan?.directory ?? root;
      setCanAutostart(writeAccess === "granted");
      const scoped = chat ? withChatScope(row, chat, chat.selectedPaths ?? row?.selected_files ?? [], {
        ...(row?.selection_state.selectedSizes ?? {}), ...chat.sizes,
      }) : row;
      setCurrentLocalFolder(directory);
      setRawMatchFolderPath(localPath || nasPath || folderKey);
      setSelectedJpgNames(whole ? [] : scoped?.selected_files ?? []);
      setExecutionMode(localPath ? "LOCAL_DIRECT" : "REMOTE_WORKER");
      if (plan) stageBridgeClassificationPlan(plan);
      setTarget({ folderKey, row: scoped, root: directory, nasPath: nasPath ?? undefined, localPath, localKey: localMatch ? localKey : undefined });
    };
    void resolve().catch((cause: unknown) => {
      if (!abort.signal.aborted) {
        const message = cause instanceof Error ? cause.message : "사진 도구를 준비하지 못했습니다.";
        setError(message);
        reportBridgeChatJob(chat, "error", message);
      }
    });
    return () => abort.abort();
  }, [chat, dropped, folder, handoff, id, local, route, setCurrentLocalFolder, setExecutionMode, setRawMatchFolderPath, setSelectedJpgNames, stageBridgeClassificationPlan, tool, whole]);

  useEffect(() => {
    const root = target?.root;
    if (!chat || !root || !canAutostart || tool === "jpg-prep" || tool === "customer-import") return;
    let active = true;
    void readLocalChatScope(root, chat, target.row, whole).then((prepared) => {
      if (active) setCheckedScope(prepared);
    }).catch((cause: unknown) => {
      if (!active) return;
      const message = cause instanceof Error ? cause.message : "작업할 사진을 확인하지 못했습니다.";
      setError(message);
      reportBridgeChatJob(chat, "error", message);
    });
    return () => { active = false; };
  }, [canAutostart, chat, target, tool, whole]);

  const confirmFolderAccess = async () => {
    if (!target) return;
    const mode = photoToolFolderPermission(tool);
    const chosen = target.root ?? await pick(mode);
    if (!chosen) return;
    const expected = (target.localPath || target.nasPath)?.split("/").at(-1);
    if (!target.root && expected && chosen.name.normalize("NFC") !== expected.normalize("NFC")) {
      setError(`“${expected}” 폴더를 열어 주세요.`);
      return;
    }
    const access = await requestBridgeFolderTrailPermission([{ name: chosen.name, handle: chosen }], mode).catch(() => "denied");
    if (access === "granted") {
      if (!target.root) {
        setCurrentLocalFolder(chosen);
        setTarget({ ...target, root: chosen });
      }
      setCanAutostart(true);
      if (jpgPrepAccess === "required") setJpgPrepAccess("authorized");
      setError("");
    } else setError("이 Mac에서 폴더 접근을 허용해 주세요.");
  };

  const remote = target?.nasPath && !target.localPath ? {
    path: target.nasPath, displayPath: target.row?.local_label ?? target.nasPath, rootName: REMOTE_NAS_ROOT_NAME,
  } : undefined;
  const usesLocalHandle = requiresLocalHandle || (tool === "jpg-prep" || tool === "classification") && Boolean(target?.localPath);
  const workingTarget = useMemo(() => checkedScope && target && chat ? {
    ...target, row: withChatScope(target.row, chat, checkedScope.paths, checkedScope.sizes),
  } : target, [chat, checkedScope, target]);
  const effectiveWhole = whole && !chat?.selectedPaths && !checkedScope;
  const selectedPaths = effectiveWhole ? undefined : workingTarget?.row?.selected_files;
  const localClassificationPrep = tool === "classification" && Boolean(chat?.prepareFirst && workingTarget?.root) && !preparedPaths;
  const transferPreparedPaths = (plan: JpgPrepPlan) => {
    if (!workingTarget?.root || !chat) return;
    const mapping = new Map(plan.rows.map((file) => [
      normalizeBridgeSelectionPath([...file.relativeDirectory, file.name].join("/")), normalizeBridgeSelectionPath(file.destinationPath),
    ]));
    setPreparedPaths((selectedPaths ?? []).map((path) => mapping.get(path) ?? path));
    setCurrentLocalFolder(workingTarget.root);
  };
  const ready = !chat || !requiresLocalHandle || Boolean(canAutostart && checkedScope);
  const windowId = window?.id;
  useEffect(() => {
    if (!windowId || !target || drop.isOpening || error) return;
    return registerOpenPhotoTool({
      context: {
        tool, sessionId, windowId, folderKey: target.folderKey, localKey: target.localKey,
        label: target.root?.name ?? target.row?.local_label ?? target.nasPath?.split("/").at(-1) ?? target.folderKey,
        selectionId: target.row?.id || undefined,
      },
      root: target.root, onReturn, jpgCommand,
    });
  }, [drop.isOpening, error, jpgCommand, onReturn, sessionId, target, tool, windowId]);
  const readingScope = Boolean(chat && requiresLocalHandle && target?.root && canAutostart && !checkedScope && !error);
  const showScope = tool === "resize" || tool === "rename" || tool === "tcut";

  useEffect(() => {
    if (tool === "tcut" && chat && workingTarget && ready && !error) reportBridgeChatJob(chat, "done", "고른 사진으로 T컷 정리 창을 열었습니다.");
  }, [chat, error, ready, tool, workingTarget]);

  return <WorkPanel tone="light" className={`${toolTheme.lightTool} ${styles.embeddedToolPanel}`} {...drop.events}>
    <header className={toolTheme.titleBar}>
      <div><strong>{BRIDGE_STANDALONE_TOOL_TITLES[tool]}</strong><small>{target?.row?.local_label ?? target?.localPath ?? target?.nasPath}</small></div>
      <span className={toolTheme.titleScope}>{whole ? "폴더 전체" : selectedPaths ? `선택 JPG ${selectedPaths.length.toLocaleString("ko-KR")}장` : ""}</span>
      <button type="button" className={toolTheme.returnButton} onClick={onReturn}>ESC Bridge로</button>
    </header>
    {drop.canDrop || drop.canPick ? <div className={toolTheme.folderDrop} data-dragging={drop.dragging}>
      <span>{drop.isOpening ? "폴더를 확인하고 있습니다." : drop.canDrop ? "작업 폴더를 이 창에 끌어다 놓으세요." : "이 Mac에서 작업할 폴더를 선택하세요."}</span>
      {drop.canPick ? <button className={styles.secondaryButton} type="button" onClick={drop.choose} disabled={drop.isOpening}>폴더 선택</button> : null}
      {dropped && photoToolFolderPermission(tool) === "readwrite" && !showScope && !canAutostart
        ? <button type="button" className={styles.secondaryButton} onClick={() => void confirmFolderAccess()}>폴더 접근 허용</button> : null}
    </div> : null}
    {drop.error ? <div className={styles.workspaceLoading} role="alert">{drop.error}</div> : null}
    {error ? <div className={styles.workspaceLoading} role="alert">{error}</div> : null}
    {!target && !error ? <div className={styles.workspaceLoading} role="status">작업 폴더와 셀렉을 불러오고 있습니다.</div> : null}
    {readingScope ? <div className={styles.workspaceLoading} role="status">작업할 JPG를 확인하고 있습니다.</div> : null}
    {target && usesLocalHandle && (!target.root || chat && requiresLocalHandle && !canAutostart) ? <div className={styles.workspaceLoading} role="status">
      <p>이 Mac에서 작업 폴더에 접근을 허용해 주세요.</p>
      {target.root || chat && supported ? <button className={styles.secondaryButton} type="button" onClick={() => void confirmFolderAccess()}>폴더 접근 허용</button> : null}
    </div> : null}
    {workingTarget && ready && !error && (!usesLocalHandle || workingTarget.root) ? <>
      {tool === "raw-match" ? <StandaloneRawCopy target={workingTarget} whole={effectiveWhole} localKey={dropped ? null : local} chat={chat} /> : null}
      {tool === "jpg-prep" ? <>
        {jpgPrepAccess === "required" ? <button type="button" className={styles.secondaryButton} onClick={() => void confirmFolderAccess()}>JPG 정리 폴더 접근 허용</button> : null}
        <JpgPrep
          bridgeEmbedded initialRemoteSelection={remote}
          previewOnOpen={jpgPrepAccess !== "required" && previewOnOpen}
          autoRunFolderKey={jpgPrepAccess === "authorized" ? workingTarget.folderKey : undefined}
          chat={chat}
          chatCommandRef={jpgCommand}
          localFolderPath={workingTarget.localPath}
          onOpenPhotoSelect={onReturn}
        />
      </> : null}
      {tool === "retouch" ? <Retouch target={workingTarget} whole={effectiveWhole} chat={chat} /> : null}
      {tool === "gallery-send" ? <GallerySend target={workingTarget} whole={effectiveWhole} chat={chat} /> : null}
      {tool === "customer-import" ? <CustomerImport target={workingTarget} whole={effectiveWhole} chat={chat} allowNewFolder={Boolean(dropped)} /> : null}
      {localClassificationPrep ? <JpgPrep bridgeEmbedded previewOnOpen autoRunFolderKey={workingTarget.folderKey}
        chat={chat} localFolderPath={workingTarget.localPath} onPrepared={transferPreparedPaths} onOpenPhotoSelect={onReturn} /> : null}
      {tool === "classification" && !localClassificationPrep ? <Sorting mode="embedded" initialRemoteSelection={remote}
        chatTask={chat} chatPaths={preparedPaths ?? selectedPaths}
        clientId={workingTarget.row?.client_id ?? undefined} workflowRunId={workingTarget.row?.workflow_run_id ?? undefined} /> : null}
      {showScope && !whole && !selectedPaths?.length ? <div className={styles.workspaceLoading} role="status">고른 사진이 없습니다. Bridge에서 작업할 사진을 골라 주세요.</div> : null}
      {showScope && (whole || selectedPaths?.length) ? <>
        <button type="button" className={styles.secondaryButton} onClick={() => void confirmFolderAccess()}>폴더 접근 허용</button>
        {tool === "resize" ? <Resize selectedPaths={selectedPaths} chat={chat} canAutostart={canAutostart} /> : null}
        {tool === "rename" ? <Rename rootDir={workingTarget.root} selectedPaths={selectedPaths} chat={chat} canAutostart={canAutostart} /> : null}
        {tool === "tcut" ? <Tcut rootDir={workingTarget.root} selectedPaths={selectedPaths} /> : null}
      </> : null}
    </> : null}
  </WorkPanel>;
}

function StandaloneRawCopy({ target, whole, localKey, chat }: {
  target: BridgePhotoToolTarget; whole: boolean; localKey: string | null; chat?: BridgeChatTaskHandoff;
}) {
  const path = target.localPath || target.nasPath;
  const count = whole ? target.row?.selection_state.fileCount : target.row?.selected_files.length;
  if (!path || (!whole && !count)) return <div className={styles.workspaceLoading} role="status">Bridge에서 별점·컬러로 RAW 매칭할 사진을 골라 주세요.</div>;
  return <OliviaBridgeRawCopy
    draft={{ source: { kind: target.localPath ? "local" : "nas", path, folderName: path.split("/").at(-1)!, displayPath: target.row?.local_label ?? path }, photos: [] }}
    selectedCount={count} onComplete={noAction} chat={chat}
    prepare={async () => {
      const key = localKey || target.folderKey;
      const localId = /^local:([^/]+)\//u.exec(key)?.[1];
      const root = target.root ?? (localId && whole ? await readBridgeFolderHandle(localId) : null);
      return prepareStandaloneRawCopy({ selection: target.row, root, localPath: target.localPath, nasPath: target.nasPath, whole });
    }}
  />;
}
