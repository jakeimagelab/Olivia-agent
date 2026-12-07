"use client";

import { useEffect, useRef, useState } from "react";
import { contiDocumentSummary } from "@/lib/conti/documentSummary";
import { useDesktopWindowMode } from "@/lib/desktopWindowContext";
import { emitShellSelection } from "@/lib/olivia/desktop/shellSelection";
import ContiCreateScreen from "@/components/conti/v2/ContiCreateScreen";
import ContiEditorWorkspace from "@/components/conti/v2/ContiEditorWorkspace";
import ContiFieldView from "@/components/conti/v2/ContiFieldView";
import { useContiStudio } from "@/components/conti/v2/useContiStudio";
import styles from "@/components/conti/v2/ContiV2.module.css";

type ResultView = "table" | "field";
type RetainedWorkspaceState = { runId: string; view: ResultView };

// DynamicWorkspace는 split/fullscreen 전환 때 Builder를 다른 트리로 옮기며 다시 마운트한다.
// 같은 브라우저 작업 중인 활성 콘티만 모듈 메모리에 보존하고, 명시적으로 닫거나 입력
// 화면으로 돌아갈 때 지운다. DB와 별개의 두 번째 문서 상태를 만들지는 않는다.
const retainedWorkspaces = new Map<string, RetainedWorkspaceState>();

function workspaceKey(clientId?: string, workflowRunId?: string, resourceId?: string) {
  return [clientId || "new-client", workflowRunId || "new-workflow", resourceId || "new-resource"].join(":");
}

// /conti와 OLIVIA OS 창이 함께 쓰는 단일 콘티 화면.
export interface ContiV2AppProps {
  /** The workspace surface reuses the editor but removes the standalone, hero-style shell. */
  surface?: "default" | "tablet" | "workspace";
  /** 실제 DesktopWindow 안에서만 고정 높이와 내부 스크롤을 사용한다. */
  embedded?: boolean;
  /** 고객관리에서 지정된 기존 콘티 한 건만 열고 생성·이전 문서 전환은 막는다. */
  documentOnly?: boolean;
  clientId?: string;
  workflowRunId?: string;
  resourceId?: string;
  launchIntent?: "new" | "client-new" | "document" | "resume";
  launchRequestId?: string;
  initialRunId?: string;
  onClose?: () => void;
  onPublished?: () => void;
  registerRequestClose?: (fn: (() => void) | null) => void;
}

export default function ContiV2App({ surface = "default", embedded = false, documentOnly = false, clientId, workflowRunId, resourceId, launchIntent, launchRequestId, initialRunId, onClose, onPublished, registerRequestClose }: ContiV2AppProps = {}) {
  const persistenceKey = workspaceKey(clientId, workflowRunId, resourceId ?? initialRunId);
  const canRetainWorkspace = persistenceKey !== "new-client:new-workflow:new-resource";
  const retained = canRetainWorkspace ? retainedWorkspaces.get(persistenceKey) : undefined;
  const [runId, setRunId] = useState<string | null>(() => retained?.runId ?? initialRunId ?? null);
  const [view, setView] = useState<ResultView>(() => retained?.view ?? "table");
  const [notices, setNotices] = useState<string[]>([]);
  const [documentScopeError, setDocumentScopeError] = useState("");
  const [legacyResourceId, setLegacyResourceId] = useState<string | undefined>(initialRunId ? undefined : resourceId);
  const [resolvingInitial, setResolvingInitial] = useState(Boolean(!retained && !initialRunId && (resourceId || workflowRunId)));
  const controller = useContiStudio(runId);
  const isDesktopWindow = useDesktopWindowMode();
  const flushSave = controller.flushSave;
  const currentDocument = controller.document;
  const shared = controller.sharing.active;

  useEffect(() => {
    if (!isDesktopWindow) return;
    if (!currentDocument || currentDocument.run.id !== runId) {
      emitShellSelection({ sourceAppId: "conti", sourceWindowId: "conti", clear: true });
      return;
    }
    const summary = contiDocumentSummary(currentDocument, shared);
    emitShellSelection({ sourceAppId: "conti", sourceWindowId: "conti", itemId: currentDocument.run.id, title: summary.title, contiSummary: summary });
  }, [currentDocument, isDesktopWindow, runId, shared]);
  const handledLaunchRequestRef = useRef(launchRequestId);

  useEffect(() => {
    if (!launchRequestId || handledLaunchRequestRef.current === launchRequestId) return;
    handledLaunchRequestRef.current = launchRequestId;
    if (launchIntent !== "new") return;
    let active = true;
    void flushSave().then((saved) => {
      if (!active || !saved) return;
      setRunId(null);
      setView("table");
      setLegacyResourceId(undefined);
      setResolvingInitial(false);
      setDocumentScopeError("");
      setNotices([]);
    });
    return () => { active = false; };
  }, [flushSave, launchIntent, launchRequestId]);

  useEffect(() => {
    if (!registerRequestClose || !onClose) return;
    registerRequestClose(() => {
      void flushSave().then((saved) => {
        if (!saved) return;
        if (canRetainWorkspace) retainedWorkspaces.delete(persistenceKey);
        onClose();
      });
    });
    return () => registerRequestClose(null);
  }, [canRetainWorkspace, flushSave, onClose, persistenceKey, registerRequestClose]);

  useEffect(() => {
    if (canRetainWorkspace && runId) retainedWorkspaces.set(persistenceKey, { runId, view });
  }, [canRetainWorkspace, persistenceKey, runId, view]);

  useEffect(() => {
    if (canRetainWorkspace && retainedWorkspaces.has(persistenceKey)) { setResolvingInitial(false); return; }
    if (initialRunId) { setResolvingInitial(false); return; }
    if (!resourceId && !workflowRunId) { setResolvingInitial(false); return; }
    setDocumentScopeError("");
    const query = new URLSearchParams();
    if (resourceId) query.set("resourceId", resourceId);
    if (workflowRunId) query.set("workflowRunId", workflowRunId);
    if (clientId) query.set("clientId", clientId);
    fetch(`/api/conti/runs?${query.toString()}`).then((response) => response.json()).then((data) => {
      if (data.ok && data.run?.id) {
        if (documentOnly && clientId && data.run.hospital_id !== clientId) {
          throw new Error("이 고객에게 연결된 콘티가 아닙니다.");
        }
        if (documentOnly && workflowRunId && data.run.workflow_run_id !== workflowRunId) {
          throw new Error("이 촬영 건에 연결된 콘티가 아닙니다.");
        }
        setLegacyResourceId(undefined);
        setRunId(data.run.id);
      } else if (documentOnly) {
        setDocumentScopeError("이 고객에게 연결된 콘티가 없습니다.");
      }
    }).catch((error) => {
      console.error("[OLIVIA] conti document load failed", error);
      if (documentOnly) setDocumentScopeError(error instanceof Error ? error.message : "이 고객의 콘티를 불러오지 못했습니다.");
    }).finally(() => setResolvingInitial(false));
  }, [canRetainWorkspace, clientId, documentOnly, initialRunId, persistenceKey, resourceId, workflowRunId]);

  const handleGenerated = (id: string, metadata?: { warnings?: string[]; spaceMatchStats?: { matched: number; total: number } }) => {
    if (canRetainWorkspace) retainedWorkspaces.set(persistenceKey, { runId: id, view: "table" });
    const match = metadata?.spaceMatchStats;
    setNotices([...(metadata?.warnings ?? []), ...(match ? [`병원 공간 자동 매칭 ${match.matched} / ${match.total}개`] : [])]);
    setLegacyResourceId(undefined);
    setRunId(id);
    setView("table");
    onPublished?.();
  };

  const openRun = (id: string) => {
    if (documentOnly) return;
    if (canRetainWorkspace) retainedWorkspaces.set(persistenceKey, { runId: id, view: "table" });
    setLegacyResourceId(undefined);
    setRunId(id);
    setView("table");
  };

  const returnToCreate = async () => {
    if (documentOnly) return;
    if (!await controller.flushSave()) return;
    if (canRetainWorkspace) retainedWorkspaces.delete(persistenceKey);
    setRunId(null);
    setNotices([]);
    setView("table");
  };

  if (resolvingInitial || (runId && controller.loading)) return <div className={styles.studioLoading}>콘티 스튜디오를 준비하는 중…</div>;

  return (
    <div className={styles.appShell} data-conti-surface={surface} data-conti-embedded={embedded}>
      {runId ? (
        <>
          {view === "table" ? (
            <ContiEditorWorkspace
              controller={controller}
              notices={notices}
              clientId={clientId}
              workflowRunId={workflowRunId}
              documentOnly={documentOnly}
              onBack={() => void returnToCreate()}
              onOpenField={() => setView("field")}
              onOpenRun={(id) => { void controller.flushSave().then((saved) => { if (saved) openRun(id); }); }}
              onPublished={onPublished}
            />
          ) : (
            <ContiFieldView controller={controller} onBack={() => setView("table")} />
          )}
        </>
      ) : documentOnly ? (
        <div className={styles.studioLoading} role="alert">{documentScopeError || "이 고객에게 연결된 콘티가 없습니다."}</div>
      ) : (
        <ContiCreateScreen surface={surface} onGenerated={handleGenerated} onOpenExisting={openRun} initialClientId={clientId} workflowRunId={workflowRunId} resourceId={legacyResourceId} />
      )}
    </div>
  );
}
