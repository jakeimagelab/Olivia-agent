"use client";

import { DocumentChoiceCancelled, useDocumentClientChoice } from "@/components/clients/DocumentClientChoice";
import { APPROVED_QUOTE_STATUSES } from "@/lib/clientWorkspace/quoteSelection";
import type { PointerEvent } from "react";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FolderOpen } from "lucide-react";
import { DocumentPortalEditorContext, useDocumentPortalEditor } from "@/components/document-mail/DocumentPortalEditorContext";
import DocumentPortalWorkspace from "@/components/document-mail/DocumentPortalWorkspace";
import { createMailingDraft } from "@/lib/mailingQueue";
import { useSaveShortcut } from "@/lib/hooks/useSaveShortcut";
import { uploadWorkflowArtifact } from "@/lib/workflowArtifacts";
import GlobalHeader from "@/components/GlobalHeader";
import ActionBar from "@/components/ui/ActionBar";
import Button from "@/components/ui/Button";
import { ModalCloseButton } from "@/components/ui/ModalCloseButton";
import { useDesktopWindowMode } from "@/lib/desktopWindowContext";
import { useOliviaContextStore } from "@/lib/store/oliviaContextStore";
import { useContractPdfHandlerStore } from "@/lib/store/useContractPdfHandlerStore";
import { computeContractDeposit } from "@/lib/contract/computeContractDeposit";
import { contractContentPayload } from "@/lib/contract/contractEdits";
import { useCoreProjectSnapshot } from "@/lib/core/client/useCoreProjectSnapshot";
import { notifyCoreSnapshotUpdated } from "@/lib/core/client/projectSnapshotEvents";
import { isContractCoreCompleted } from "@/lib/core/readModels/projectViewState";
import {
  buildContractHtml,
  CONTRACT_BRAND_CONFIG,
  normalizeContractQuoteData,
  type ContractBrand,
  type ContractQuoteData as QuoteData,
} from "@/lib/contract/contractDocument";
import ContractDocumentPreview from "./ContractDocumentPreview";
import ContractTermsEditor from "./ContractTermsEditor";
import styles from "./ContractBuilder.module.css";

const THEME: Record<ContractBrand, {
  teal: string; orange: string;
  bg: string; surface: string; border: string;
  muted: string; hint: string; txt: string; mint: string;
}> = {
  photoclinic: {
    teal: "#155855", orange: "#E85D2C",
    bg: "#EDF5F3", surface: "#FFFFFF", border: "#C8DDD9",
    muted: "#5A7470", hint: "#9BB5B0", txt: "#1C2B28", mint: "#EAF4F2",
  },
  jakeimage: {
    teal: "#162238", orange: "#2f4a73",
    bg: "#EEF1F5", surface: "#FFFFFF", border: "#CDDAEA",
    muted: "#5A6A80", hint: "#9BA9BB", txt: "#1C2632", mint: "#EEF2F7",
  },
};

const fmt = (n: number) => (n || 0).toLocaleString("ko-KR");
const quoteTaxLabel = (taxMode: QuoteData["taxMode"]) => (
  taxMode === "excluded" ? "부가세 제외" : taxMode === "included" ? "부가세 포함(10%)" : "부가세(10%)"
);

type ContractBuilderProps = {
  mode?: "page" | "modal";
  /** 고객관리에서 지정된 기존 계약서 한 건만 연다. */
  documentOnly?: boolean;
  clientId?: string;
  workflowRunId?: string;
  resourceId?: string;
  sourceQuoteId?: string;
  startInPreview?: boolean;
  onClose?: () => void;
  onPublished?: () => void;
  registerRequestClose?: (fn: (() => void) | null) => void;
};

export default function ContractBuilder(props: ContractBuilderProps = {}) {
  const portal = useContext(DocumentPortalEditorContext);
  const editor = <ContractEditor {...props} />;
  return portal ? editor : <DocumentPortalWorkspace primaryKind="contract" embedded={props.mode === "modal"}>{editor}</DocumentPortalWorkspace>;
}

function ContractEditor({
  mode = "page",
  documentOnly = false,
  clientId: modalClientId,
  workflowRunId: modalWorkflowRunId,
  resourceId,
  sourceQuoteId,
  onClose,
  onPublished,
  registerRequestClose,
}: ContractBuilderProps) {
  const isModal = mode === "modal";
  const isDesktopWindow = useDesktopWindowMode() && isModal;
  const documentPortal = useContext(DocumentPortalEditorContext);
  const sidebar = documentPortal?.sidebar;
  const portalEditorActive = documentPortal?.active !== false;
  const resetSidebar = sidebar?.reset;
  useEffect(() => resetSidebar?.(), [modalClientId, modalWorkflowRunId, resetSidebar, resourceId, sourceQuoteId]);
  const signatureCanvasRef = useRef<HTMLCanvasElement>(null);
  const isSigningRef = useRef(false);
  const [quote,      setQuote]      = useState<QuoteData | null>(null);
  const [pdfGenerating, setPdfGenerating] = useState(false);
  const [error,      setError]      = useState("");
  const [signatureDataUrl, setSignatureDataUrl] = useState("");
  const [mailingQueued, setMailingQueued] = useState(false);
  const [mailingNotice, setMailingNotice] = useState("");
  const [contractId, setContractId] = useState<string | null>(null);
  const [loadedEditLock, setLoadedEditLock] = useState<string | null>(null);
  const savedContractRef = useRef<{ id: string; updatedAt?: string | null } | null>(null);
  const { requestDocumentSave, customerChoice } = useDocumentClientChoice();
  const [linkedWorkflowRunId, setLinkedWorkflowRunId] = useState<string | undefined>(modalWorkflowRunId);
  const [sourceQuoteRecordId, setSourceQuoteRecordId] = useState<string | null>(sourceQuoteId ?? null);
  const [sourceQuoteApproved, setSourceQuoteApproved] = useState<boolean | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [publishState, setPublishState] = useState<"idle" | "publishing" | "done" | "error">("idle");
  const [completeState, setCompleteState] = useState<"idle" | "completing" | "done" | "error">("idle");
  const [showDownloadMenu, setShowDownloadMenu] = useState(false);
  const [openingPortal, setOpeningPortal] = useState(false);
  const [customerSignature, setCustomerSignature] = useState<{ signerName: string; signedAt: string } | null>(null);
  const [brand, setBrand] = useState<ContractBrand>("photoclinic");
  const C = THEME[brand];
  const cfg = CONTRACT_BRAND_CONFIG[brand];

  // Workspace Modal 모드 전용 — dirty 추적/자동저장/닫기 확인 (mode="page"일 땐 전부 미사용).
  const [savedSnapshot, setSavedSnapshot] = useState("");
  const pendingSaveRef = useRef<{ snapshot: string; task: Promise<string | null> } | null>(null);
  const documentSnapshot = useMemo(() => JSON.stringify({ quote, signatureDataUrl }), [quote, signatureDataUrl]);
  const latestSnapshotRef = useRef(documentSnapshot);
  latestSnapshotRef.current = documentSnapshot;
  const savedSnapshotRef = useRef(savedSnapshot);
  savedSnapshotRef.current = savedSnapshot;
  const contractHtml = useMemo(() => quote ? buildContractHtml(quote, signatureDataUrl, brand) : "", [quote, signatureDataUrl, brand]);
  const [autosaveStatus, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveFailureReason, setSaveFailureReason] = useState("");
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const saveFailureNotice = saveFailureReason
    ? `저장 실패 — ${saveFailureReason}. 서버 메시지를 확인한 뒤 내용을 고치고 다시 저장해주세요.`
    : "저장 실패 — 서버가 사유를 보내지 않았습니다. 네트워크 연결을 확인한 뒤 다시 저장해주세요.";

  // QuoteBuilder.tsx는 이 4줄을 이미 갖고 있지만 ContractBuilder.tsx엔 없었다 — 채팅 경유로
  // 열릴 때는 actionRouter.ts의 OPEN_WORKSPACE 케이스가 대신 context.setWorkspace()를 호출해
  // 지금까지도 동작했지만, 계약서 페이지를 직접 방문했을 땐 채팅 컨텍스트가 전혀 안 잡혔다
  // (2026-08-30, PHASE 3). QuoteBuilder와 동일하게 무조건 호출한다.
  const setOliviaWorkspace = useOliviaContextStore((state) => state.setWorkspace);
  const setOliviaProject = useOliviaContextStore((state) => state.setProject);
  const setOliviaCurrentDocumentTotal = useOliviaContextStore((state) => state.setCurrentDocumentTotal);
  const setOliviaCurrentDocument = useOliviaContextStore((state) => state.setCurrentDocument);
  const setOliviaPageContext = useOliviaContextStore((state) => state.setPageContext);
  useEffect(() => {
    if (modalWorkflowRunId) {
      setLinkedWorkflowRunId(modalWorkflowRunId);
      setOliviaProject(modalWorkflowRunId);
    }
  }, [modalWorkflowRunId, setOliviaProject]);

  useEffect(() => {
    if (isModal) return;
    const workflowRunId = new URLSearchParams(window.location.search).get("workflowRunId") || undefined;
    if (workflowRunId) setLinkedWorkflowRunId(workflowRunId);
  }, [isModal]);

  const contractDocumentId = resourceId || contractId || undefined;
  const contractContextClientName = quote?.hospitalName || undefined;
  const hasContractQuote = Boolean(quote);
  const {
    snapshot: coreSnapshot,
    loading: coreSnapshotLoading,
    refresh: refreshCoreSnapshot,
  } = useCoreProjectSnapshot(linkedWorkflowRunId);
  const coreQuoteId = coreSnapshot?.resources.quote?.id;
  const coreQuoteApproved = coreSnapshot?.resources.quote?.approved;
  const contractCoreCompleted = Boolean(
    contractDocumentId
    && coreSnapshot
    && isContractCoreCompleted(coreSnapshot, contractDocumentId),
  );
  const editLock = loadedEditLock ?? (contractCoreCompleted || completeState === "done" ? "최종완료된 계약서입니다." : null);
  const dirty = Boolean(isModal && quote && !editLock && documentSnapshot !== savedSnapshot);
  useEffect(() => {
    if (!portalEditorActive) return;
    const current = useOliviaContextStore.getState();
    if (current.activeWorkspace !== "contract" || current.activeResourceId !== contractDocumentId) {
      setOliviaWorkspace("contract", contractDocumentId);
    }
    return () => {
      const latest = useOliviaContextStore.getState();
      if (latest.activeWorkspace === "contract" && latest.activeResourceId === contractDocumentId) {
        latest.setWorkspace(undefined, undefined);
      }
    };
  }, [contractDocumentId, portalEditorActive, setOliviaWorkspace]);

  useEffect(() => {
    if (!portalEditorActive) return;
    setOliviaCurrentDocument(
      contractDocumentId,
      "contract",
      contractContextClientName ? `${contractContextClientName} 계약서` : "계약서",
      {
        ...(modalClientId ? { clientId: modalClientId, clientName: contractContextClientName } : {}),
        ...(linkedWorkflowRunId ? { projectId: linkedWorkflowRunId, projectName: contractContextClientName } : {}),
      },
    );
    const canComplete = hasContractQuote && !contractCoreCompleted;
    setOliviaPageContext({
      pageMode: contractDocumentId ? "edit" : "create",
      capabilities: ["contract.edit", "contract.sign", "contract.complete", "contract.publish", "contract.download_pdf"],
      documentStatus: publishState === "done" ? "published" : contractCoreCompleted ? "final" : "draft",
      brand,
      canEdit: !editLock && publishState !== "done",
      canComplete,
      canPublish: Boolean(contractDocumentId),
      canFinalize: canComplete,
    });
  }, [brand, contractContextClientName, contractCoreCompleted, contractDocumentId, editLock, hasContractQuote, linkedWorkflowRunId, modalClientId, portalEditorActive, publishState, setOliviaCurrentDocument, setOliviaPageContext]);

  useEffect(() => {
    if (!portalEditorActive) return;
    setOliviaCurrentDocumentTotal(quote?.totalAmount, dirty);
    return () => setOliviaCurrentDocumentTotal(undefined, undefined);
  }, [quote?.totalAmount, dirty, portalEditorActive, setOliviaCurrentDocumentTotal]);

  useEffect(() => {
    if (!isModal || (!resourceId && !sourceQuoteId)) return;
    const controller = new AbortController();
    const { signal } = controller;
    setError("");

    const read = async (url: string) => {
      const response = await fetch(url, { signal, cache: "no-store" });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.ok) throw new Error(payload?.error || "계약서 정보를 불러오지 못했습니다.");
      return payload;
    };

    const loadContract = async (id: string, refresh = false) => {
      const initialSnapshot = latestSnapshotRef.current;
      const payload = await read(`/api/contracts/${encodeURIComponent(id)}`);
      if (signal.aborted || (refresh && initialSnapshot !== latestSnapshotRef.current)) return;
      const contract = payload.data as Record<string, unknown>;
      const clientId = typeof contract.client_id === "string" ? contract.client_id : undefined;
      const workflowRunId = typeof contract.workflow_run_id === "string" ? contract.workflow_run_id : undefined;
      if (documentOnly && modalClientId && clientId !== modalClientId) throw new Error("이 고객에게 연결된 계약서가 아닙니다.");
      if (documentOnly && modalWorkflowRunId && workflowRunId !== modalWorkflowRunId) throw new Error("이 촬영 건에 연결된 계약서가 아닙니다.");
      const loadedQuote = normalizeContractQuoteData(contract.quote_data, contract);
      if (!loadedQuote) throw new Error("저장된 계약서에 견적 정보가 없습니다.");
      const signature = String(contract.signature_data_url ?? "");
      savedContractRef.current = { id, updatedAt: typeof contract.updated_at === "string" ? contract.updated_at : null };
      setSavedSnapshot(JSON.stringify({ quote: loadedQuote, signatureDataUrl: signature }));
      setContractId(id);
      setLinkedWorkflowRunId(workflowRunId ?? modalWorkflowRunId);
      setSourceQuoteRecordId(typeof contract.source_quote_id === "string" ? contract.source_quote_id : null);
      setSourceQuoteApproved(null);
      setLoadedEditLock(typeof payload.editLock === "string" ? payload.editLock : null);
      setCustomerSignature(payload.customerSignature ?? null);
      setBrand(/^(?:JKQ|JI)-/.test(loadedQuote.quoteNumber) ? "jakeimage" : "photoclinic");
      setQuote(loadedQuote);
      setSignatureDataUrl(signature);
      setOliviaCurrentDocument(id, "contract", `${loadedQuote.hospitalName || "고객"} 계약서`, {
        clientId, clientName: loadedQuote.hospitalName || undefined,
        projectId: workflowRunId, projectName: loadedQuote.hospitalName || undefined,
      });
    };

    const loadError = (cause: unknown) => {
      if (signal.aborted) return;
      console.error("contract load failed", cause);
      setError(cause instanceof Error ? cause.message : "계약서 정보를 불러오지 못했습니다.");
    };

    const openSourceQuote = async (quoteId: string) => {
      const encodedId = encodeURIComponent(quoteId);
      const [quoteResult, contractResult] = await Promise.all([
        read(`/api/quotes/${encodedId}`),
        read(`/api/contracts?sourceQuoteId=${encodedId}&limit=1`),
      ]);
      if (signal.aborted) return;
      const existingId = contractResult.contracts[0]?.id;
      if (typeof existingId === "string") {
        await loadContract(existingId);
        return;
      }
      const sourceQuote = quoteResult.quote as Record<string, unknown>;
      const loadedQuote = normalizeContractQuoteData(sourceQuote, sourceQuote);
      if (!loadedQuote?.items.length) throw new Error("선택한 견적서에 계약서로 가져올 항목이 없습니다.");
      const formState = sourceQuote.form_state as { brand?: string } | null;
      setBrand(formState?.brand === "jakeimage" ? "jakeimage" : "photoclinic");
      setQuote(loadedQuote);
      setSignatureDataUrl("");
      if (typeof sourceQuote.workflow_run_id === "string") setLinkedWorkflowRunId(sourceQuote.workflow_run_id);
      setSourceQuoteRecordId(quoteId);
      setSourceQuoteApproved(APPROVED_QUOTE_STATUSES.has(String(sourceQuote.status || "draft")));
      setSavedSnapshot(JSON.stringify({ quote: loadedQuote, signatureDataUrl: "" }));
    };

    if (resourceId) void loadContract(resourceId).catch(loadError);
    else if (sourceQuoteId) void openSourceQuote(sourceQuoteId).catch(loadError);

    const onRefresh = (event: Event) => {
      const detail = (event as CustomEvent<{ resource?: string; resourceId?: string }>).detail;
      const id = savedContractRef.current?.id;
      if (!id || (detail?.resource && detail.resource !== "contract") || (detail?.resourceId && detail.resourceId !== id)) return;
      if (!pendingSaveRef.current && latestSnapshotRef.current === savedSnapshotRef.current) {
        void loadContract(id, true).catch(loadError);
      }
    };
    window.addEventListener("olivia-resource-refresh", onRefresh);
    window.addEventListener("focus", onRefresh);
    return () => {
      controller.abort();
      window.removeEventListener("olivia-resource-refresh", onRefresh);
      window.removeEventListener("focus", onRefresh);
    };
  }, [documentOnly, isModal, modalClientId, modalWorkflowRunId, resourceId, setOliviaCurrentDocument, sourceQuoteId]);

  useEffect(() => {
    if (!isModal || resourceId || sourceQuoteId || savedContractRef.current) return;
    if (documentOnly) {
      setError("이 고객에게 연결된 계약서가 없습니다.");
      return;
    }
    if (!modalClientId) {
      setError("고객이 지정되지 않아 계약서를 열 수 없습니다. 고객관리에서 고객을 선택한 뒤 다시 시도해주세요.");
      return;
    }
    if (linkedWorkflowRunId && coreSnapshotLoading) return;
    setError("");
    const suffix = linkedWorkflowRunId
      ? `?workflowRunId=${encodeURIComponent(linkedWorkflowRunId)}`
      : "";
    const controller = new AbortController();
    fetch(`/api/clients/${modalClientId}${suffix}`, { signal: controller.signal })
      .then((r) => r.json())
      .then(async (clientResponse) => {
        if (!clientResponse.ok) throw new Error(clientResponse.error || "계약서에 연결된 고객 정보를 불러오지 못했습니다.");
        const client = clientResponse.client;
        setOliviaCurrentDocument(undefined, "contract", `${coreSnapshot?.client.name || client?.name || "고객"} 계약서`, {
          clientId: modalClientId,
          clientName: coreSnapshot?.client.name || client?.name || client?.hospital_name,
          projectId: linkedWorkflowRunId,
          projectName: coreSnapshot?.project.name || clientResponse.workflowRun?.project_name || client?.name,
        });
        const quoteId = coreQuoteId;
        if (quoteId) {
          const qResponse = await fetch(`/api/quotes/${quoteId}`, { signal: controller.signal });
          const qRes = await qResponse.json().catch(() => null);
          if (!qResponse.ok || !qRes?.ok) throw new Error(qRes?.error || "견적 정보를 불러오지 못했습니다.");
          if (qRes.ok) {
            const q = qRes.quote;
            const loadedQuote = normalizeContractQuoteData(q, q);
            if (!loadedQuote) throw new Error("견적 정보를 계약서로 가져오지 못했습니다.");
            if (typeof q.workflow_run_id === "string") setLinkedWorkflowRunId(q.workflow_run_id);
            setSourceQuoteRecordId(quoteId);
            setSourceQuoteApproved(
              typeof coreQuoteApproved === "boolean"
                ? coreQuoteApproved
                : APPROVED_QUOTE_STATUSES.has(String(q.status || "draft")),
            );
            setBrand(q.form_state?.brand === "jakeimage" ? "jakeimage" : "photoclinic");
            setSavedSnapshot(JSON.stringify({ quote: loadedQuote, signatureDataUrl: "" }));
            setQuote(loadedQuote);
            return;
          }
        }
        setSourceQuoteRecordId(null);
        setSourceQuoteApproved(null);
        const today = new Date().toISOString().slice(0, 10);
        const loadedQuote: QuoteData = {
          hospitalName: coreSnapshot?.client.name || client?.name || "",
          contactName: client?.manager_name || "",
          phone: client?.phone || "",
          email: client?.email || "",
          quoteNumber: "",
          quoteDate: today,
          shootDate: null,
          validUntil: today,
          items: [],
          supplyAmount: 0, discountAmount: 0, vat: 0, taxMode: "separate",
          totalAmount: 0, depositAmount: 0, balanceAmount: 0,
          memos: null,
        };
        setSavedSnapshot(JSON.stringify({ quote: loadedQuote, signatureDataUrl: "" }));
        setQuote(loadedQuote);
      })
      .catch((loadError) => {
        if (controller.signal.aborted) return;
        console.error("contract client load failed", loadError);
        setError(loadError instanceof Error ? loadError.message : "계약서 고객 정보를 불러오지 못했습니다.");
      });
    return () => controller.abort();
  }, [coreQuoteApproved, coreQuoteId, coreSnapshot?.client.name, coreSnapshot?.project.name, coreSnapshotLoading, documentOnly, isModal, linkedWorkflowRunId, modalClientId, modalWorkflowRunId, resourceId, setOliviaCurrentDocument, sourceQuoteId]);

  useEffect(() => {
    if (isModal) return;
    const params   = new URLSearchParams(window.location.search);
    const clientId = params.get("client_id") || params.get("clientId");
    const raw      = params.get("data");
    const brandParam = params.get("brand");
    const activeBrand: ContractBrand = brandParam === "jakeimage" ? "jakeimage" : "photoclinic";
    setBrand(activeBrand);
    const activeCfg = CONTRACT_BRAND_CONFIG[activeBrand];

    // client_id로 고객 정보를 불러와 최소 견적 데이터 생성
    if (clientId && !raw) {
      fetch(`/api/clients/${clientId}`)
        .then(r => r.json())
        .then(d => {
          if (!d.ok || !d.client) throw new Error(d.error || "계약서 고객 정보를 불러오지 못했습니다.");
          const c = d.client;
          const today = new Date().toISOString().slice(0, 10);
          setQuote({
            hospitalName: c.name || c.hospital_name || "",
            contactName: c.manager_name || c.contact_name || "",
            phone: c.phone || "",
            email: c.email || "",
            quoteNumber: "",
            quoteDate: today,
            shootDate: null,
            validUntil: today,
            items: [],
            supplyAmount: 0, discountAmount: 0, vat: 0, taxMode: "separate",
            totalAmount: 0, depositAmount: 0, balanceAmount: 0,
            memos: null,
          });
          setOliviaCurrentDocument(undefined, "contract", `${c.name || c.hospital_name || "고객"} 계약서`, {
            clientId,
            clientName: c.name || c.hospital_name,
            projectId: params.get("workflowRunId") || undefined,
            projectName: c.name || c.hospital_name,
          });
        })
        .catch((loadError) => {
          console.error("contract page client load failed", loadError);
          setError(loadError instanceof Error ? loadError.message : "계약서 고객 정보를 불러오지 못했습니다.");
        });
      return;
    }

    if (!raw) {
      setError("계약서에 연결된 고객이나 견적서가 없습니다. 고객관리에서 고객을 선택한 뒤 다시 시도해주세요.");
      return;
    }
    try {
      const data: QuoteData = JSON.parse(decodeURIComponent(raw));
      setQuote(data);
      // 계약서 데이터 로드 시 자동으로 메일링함에 저장
      createMailingDraft({
        type: "contract",
        source_module: "contract",
        source_id: data.quoteNumber,
        hospital_name: data.hospitalName,
        contact_name: data.contactName,
        to_email: data.email,
        subject: `[${activeCfg.label}] ${data.hospitalName} 촬영 계약서`,
        body: `${activeCfg.label} 촬영 계약서를 발송드립니다.\n내용 확인 후 서명하여 회신 부탁드립니다.\n\n계약 금액: ${(data.totalAmount || 0).toLocaleString("ko-KR")}원\n계약금 (50%): ${(data.depositAmount || 0).toLocaleString("ko-KR")}원\n잔금 (50%): ${(data.balanceAmount || 0).toLocaleString("ko-KR")}원`,
      }).then(() => {
        setMailingQueued(true);
        setMailingNotice("계약서가 올리비아 메일링함에 자동 저장되었습니다.");
        setTimeout(() => setMailingNotice(""), 5000);
      });
    } catch {
      setError("견적 데이터를 불러올 수 없습니다.");
    }
  }, [isModal, setOliviaCurrentDocument]);

  const changeQuote = (update: Partial<QuoteData>) => {
    if (!editLock) setQuote((current) => current ? { ...current, ...update } : current);
  };

  const updateQuote = (key: keyof QuoteData, value: string) => changeQuote({ [key]: value });

  const getSignaturePoint = (event: PointerEvent<HTMLCanvasElement>) => {
    const canvas = signatureCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();

    return {
      x: ((event.clientX - rect.left) / rect.width) * canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * canvas.height
    };
  };

  const startSignature = (event: PointerEvent<HTMLCanvasElement>) => {
    if (editLock) return;
    const canvas = signatureCanvasRef.current;
    const point = getSignaturePoint(event);
    if (!canvas || !point) return;

    event.currentTarget.setPointerCapture(event.pointerId);
    isSigningRef.current = true;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.strokeStyle = "#111111";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(point.x, point.y);
  };

  const drawSignature = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!isSigningRef.current) return;
    const canvas = signatureCanvasRef.current;
    const point = getSignaturePoint(event);
    if (!canvas || !point) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.lineTo(point.x, point.y);
    ctx.stroke();
  };

  const finishSignature = () => {
    const canvas = signatureCanvasRef.current;
    if (!canvas || !isSigningRef.current) return;
    isSigningRef.current = false;
    setSignatureDataUrl(canvas.toDataURL("image/png"));
  };

  const clearSignature = () => {
    if (editLock) return;
    const canvas = signatureCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    setSignatureDataUrl("");
  };

  const contractFileName = () =>
    `${cfg.label}_계약서_${quote?.hospitalName || "고객"}_${quote?.quoteDate || ""}.pdf`;

  // onResult는 선택 인자다 — 사람이 누르는 다운로드 버튼은 그대로 두고, Agent가 채팅으로
  // 트리거할 때만(useContractPdfHandlerStore.pdfHandler, 아래 등록 effect) 실제 성공/실패를
  // 알려준다. QuoteBuilder.tsx의 downloadPdf(onResult?) 확장과 동일한 패턴(PHASE 2).
  const downloadPdf = async (onResult?: (result: { success: boolean; error?: string }) => void) => {
    if (!contractHtml || !quote) {
      onResult?.({ success: false, error: "계약서 화면을 찾지 못했어요." });
      return;
    }
    setPdfGenerating(true); setError("");
    try {
      const savedContractId = await handleSave();
      if (!savedContractId) throw new Error("계약 DB 저장에 실패했습니다.");
      const pdfResponse = await fetch(`/api/contracts/${encodeURIComponent(savedContractId)}/pdf`, {
        cache: "no-store",
      });
      if (!pdfResponse.ok) {
        const payload = await pdfResponse.json().catch(() => null) as { error?: string } | null;
        throw new Error(payload?.error || "계약서 PDF를 생성하지 못했습니다.");
      }
      const pdfBlob = await pdfResponse.blob();
      if (pdfBlob.type !== "application/pdf") {
        throw new Error("계약서 PDF 응답 형식이 올바르지 않습니다.");
      }
      const fileName = contractFileName();
      const pageParams = new URLSearchParams(window.location.search);
      try {
        // 고객 레코드가 아직 CRM에 없어 연결에 실패해도 로컬 PDF 저장은 막지 않는다.
        await uploadWorkflowArtifact({
          file: pdfBlob,
          fileName,
          documentType: "contract",
          sourceTable: "contracts",
          sourceId: savedContractId,
          title: `${quote.hospitalName} 촬영 계약서`,
          hospitalName: quote.hospitalName,
          clientId: effectiveClientId(pageParams),
          workflowRunId: effectiveWorkflowRunId(pageParams),
        });
      } catch (artifactError) {
        console.error("workflow artifact upload failed (non-blocking)", artifactError);
      }
      const downloadUrl = URL.createObjectURL(pdfBlob);
      const anchor = document.createElement("a");
      anchor.href = downloadUrl;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 30_000);
      onResult?.({ success: true });
    } catch (e: any) {
      setError(e.message || "PDF 생성에 실패했습니다.");
      onResult?.({ success: false, error: e.message || "PDF 생성에 실패했습니다." });
    } finally {
      setPdfGenerating(false);
    }
  };

  // downloadPdf는 렌더마다 새로 만들어지는 클로저라 등록 effect는 마운트 시 한 번만 실행하고,
  // 최신 함수는 ref로 갱신한다(QuoteBuilder.tsx와 동일한 advanced-use-latest 패턴).
  const downloadPdfRef = useRef(downloadPdf);
  useEffect(() => {
    downloadPdfRef.current = downloadPdf;
  });
  useEffect(() => {
    const handler = () =>
      new Promise<{ success: boolean; error?: string }>((resolve) => {
        void downloadPdfRef.current((result) => resolve(result));
      });
    useContractPdfHandlerStore.getState().registerPdfHandler(handler);
    return () => {
      if (useContractPdfHandlerStore.getState().pdfHandler === handler) useContractPdfHandlerStore.getState().registerPdfHandler(null);
    };
  }, []);

  /* ── Excel 다운로드 (열너비 적용, 2시트) — 코드 요청서 3차 2번 항목, 견적서/콘티와
     같은 패턴(xlsx 패키지, aoa_to_sheet) ── */
  const downloadExcel = async () => {
    if (!quote) return;
    const XLSX = await import("xlsx");
    const hospitalName = quote.hospitalName || "병원";
    const payments = quote.depositRate == null ? quote : computeContractDeposit(quote.totalAmount, quote.depositRate);

    const styleSheet = (ws: any, colWidths: number[]) => {
      ws["!cols"] = colWidths.map((w) => ({ wch: w }));
      return ws;
    };

    const infoWs = styleSheet(XLSX.utils.aoa_to_sheet([
      ["병원명", quote.hospitalName],
      ["담당자", quote.contactName],
      ["연락처", quote.phone],
      ["이메일", quote.email],
      ["견적번호", quote.quoteNumber],
      ["견적일", quote.quoteDate],
      ["촬영예정일", quote.shootDate || ""],
      ["유효기간", quote.validUntil],
    ]), [14, 30]);

    const itemsWs = styleSheet(XLSX.utils.aoa_to_sheet([
      ["항목명", "상세", "단가", "수량", "소계", "비고"],
      ...quote.items.map((item) => [item.name, item.detail || "", item.unitPrice, item.qty, item.subtotal, item.note || ""]),
      [],
      ["공급가액", "", "", "", quote.supplyAmount, ""],
      ["할인", "", "", "", -quote.discountAmount, ""],
      [quoteTaxLabel(quote.taxMode), "", "", "", quote.vat, ""],
      ["합계", "", "", "", quote.totalAmount, ""],
      ["선금", "", "", "", payments.depositAmount, ""],
      ["잔금", "", "", "", payments.balanceAmount, ""],
    ]), [24, 22, 12, 8, 14, 16]);

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, infoWs, "기본정보");
    XLSX.utils.book_append_sheet(wb, itemsWs, "계약내역");
    XLSX.writeFile(wb, `${hospitalName}_계약서.xlsx`);
  };

  const publishToPortal = async () => {
    setPublishState("publishing"); setError("");
    try {
      const savedContractId = await handleSave();
      if (!savedContractId) throw new Error("계약 DB 저장에 실패했습니다.");
      const pageParams = new URLSearchParams(window.location.search);
      const r = await fetch(`/api/contracts/${savedContractId}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: effectiveClientId(pageParams) || undefined,
          workflowRunId: effectiveWorkflowRunId(pageParams) || undefined,
        }),
      });
      const d = await r.json();
      if (!d.ok) throw new Error(d.error);
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(d.portalUrl).catch((error) => { console.error("[OLIVIA] Suppressed promise rejection", error); });
      }
      setPublishState("done");
      const workflowRunId = effectiveWorkflowRunId(pageParams);
      if (workflowRunId) {
        await refreshCoreSnapshot();
        notifyCoreSnapshotUpdated(workflowRunId);
      }
      setTimeout(() => setPublishState("idle"), 3000);
      if (isModal) setTimeout(() => { onPublished?.(); onClose?.(); }, 700);
    } catch (e: any) {
      setError(e.message || "포털 공개에 실패했습니다.");
      setPublishState("error");
      setTimeout(() => setPublishState("idle"), 3000);
    }
  };

  // "최종완료" — 코드 요청서 2차(2026-08-16) 2번 항목. 저장 → 워크플로우 contract 단계 완료 처리 →
  // 다음 단계로 진행까지 승인 없이 즉시 처리한다. 포털 공개와 완전히 분리된 동작.
  const completeContractStep = async () => {
    setCompleteState("completing"); setError("");
    try {
      const savedContractId = await handleSave();
      if (!savedContractId) throw new Error("계약 DB 저장에 실패했습니다.");
      const pageParams = new URLSearchParams(isModal ? "" : window.location.search);
      const workflowRunId = effectiveWorkflowRunId(pageParams);
      if (!workflowRunId) throw new Error("계약서에 연결된 프로젝트가 없습니다. 먼저 견적서를 완료해 프로젝트를 생성해주세요.");
      const r = await fetch(`/api/contracts/${savedContractId}/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workflowRunId }),
      });
      const d = await r.json().catch(() => null);
      if (!r.ok || !d?.ok) throw new Error(d?.error || "최종완료 처리에 실패했습니다.");
      setCompleteState("done");
      await refreshCoreSnapshot();
      notifyCoreSnapshotUpdated(workflowRunId);
    } catch (e: any) {
      setError(e.message || "최종완료 처리에 실패했습니다.");
      setCompleteState("error");
    }
  };

  // 페이지 모드는 URL 쿼리(client_id/workflowRunId)에서, 모달 모드는 props에서 읽는다.
  const effectiveClientId = (pageParams: URLSearchParams) =>
    isModal ? modalClientId : (pageParams.get("client_id") || pageParams.get("clientId"));
  const effectiveWorkflowRunId = (pageParams: URLSearchParams) =>
    linkedWorkflowRunId || (isModal ? modalWorkflowRunId : pageParams.get("workflowRunId"));

  const persistDraft = async (draft: QuoteData, snapshot: string, existingId?: string | null): Promise<string | null> => {
    setSaveState("saving");
    setAutosaveStatus("saving");
    setError("");
    const pageParams = new URLSearchParams(isModal ? "" : window.location.search);
    const payload = {
      ...contractContentPayload(draft),
      signatureDataUrl: signatureDataUrl || null,
      hospitalName: draft.hospitalName,
      contactName: draft.contactName,
      email: draft.email,
      clientId: effectiveClientId(pageParams) || undefined,
      workflowRunId: effectiveWorkflowRunId(pageParams) || undefined,
    };

    const write = async (url: string, method: "POST" | "PATCH", body: object) => {
      const { response, data: result } = await requestDocumentSave(url, draft.hospitalName, (clientId) => ({
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(clientId ? { ...body, clientId } : body),
      }));
      if (!response.ok || !result?.ok) throw new Error(result?.error || "계약서를 저장하지 못했습니다.");
      return result;
    };

    try {
      let savedId = existingId || savedContractRef.current?.id;
      let updatedAt: string | null | undefined;
      if (!savedId && sourceQuoteRecordId && sourceQuoteApproved) {
        const created = await write("/api/contracts/from-quote", "POST", { quoteId: sourceQuoteRecordId });
        if (created.idempotent) {
          throw new Error("이 견적의 계약서가 이미 생성되었습니다. 입력 내용을 복사한 뒤 계약서를 다시 열어 주세요.");
        }
        savedId = String(created.contractId);
        savedContractRef.current = { id: savedId };
        setContractId(savedId);
        if (typeof created.workflowRunId === "string") setLinkedWorkflowRunId(created.workflowRunId);
      }
      if (savedId) {
        const expectedUpdatedAt = savedContractRef.current?.id === savedId ? savedContractRef.current.updatedAt : undefined;
        const saved = await write(`/api/contracts/${encodeURIComponent(savedId)}`, "PATCH", { ...payload, expectedUpdatedAt });
        updatedAt = saved.updatedAt;
        if (saved.workflowRunId) setLinkedWorkflowRunId(saved.workflowRunId);
      } else {
        const created = await write("/api/contracts", "POST", {
          ...payload, quoteNumber: draft.quoteNumber, sourceQuoteId: sourceQuoteRecordId,
        });
        savedId = String(created.id);
        updatedAt = created.updatedAt;
        if (created.workflowRunId) setLinkedWorkflowRunId(created.workflowRunId);
        setContractId(savedId);
      }
      savedContractRef.current = { id: savedId, updatedAt };
      savedSnapshotRef.current = snapshot;
      setSavedSnapshot(snapshot);
      setSaveState("saved");
      setSaveFailureReason("");
      setAutosaveStatus("saved");
      setTimeout(() => setSaveState((state) => state === "saved" ? "idle" : state), 2000);
      documentPortal?.onSaved();
      return savedId;
    } catch (saveError) {
      if (saveError instanceof DocumentChoiceCancelled) {
        setSaveState("idle");
        setAutosaveStatus("idle");
        return null;
      }
      const reason = saveError instanceof Error ? saveError.message : "계약서를 저장하지 못했습니다.";
      setError(reason);
      setSaveFailureReason(reason);
      setSaveState("error");
      setAutosaveStatus("error");
      return null;
    }
  };

  const handleSave = (): Promise<string | null> => {
    if (!quote || editLock) return Promise.resolve(contractId);
    const previous = pendingSaveRef.current;
    if (previous?.snapshot === documentSnapshot) return previous.task;
    if (!previous && contractId && savedSnapshotRef.current === documentSnapshot) return Promise.resolve(contractId);

    const task = (async () => {
      const previousId = await previous?.task;
      if (previous && !previousId) return null;
      return persistDraft(quote, documentSnapshot, previousId ?? contractId);
    })();
    pendingSaveRef.current = { snapshot: documentSnapshot, task };
    void task.then(() => {
      if (pendingSaveRef.current?.task === task) pendingSaveRef.current = null;
    });
    return task;
  };

  useDocumentPortalEditor(async () => {
    if (editLock) return true;
    return Boolean(await handleSave());
  });

  const openContractPortal = async () => {
    if (!sidebar || openingPortal) return;
    const content = (id: string) => ({
      target: {
        anchor: sourceQuoteRecordId ? { kind: "quote" as const, id: sourceQuoteRecordId } : { kind: "contract" as const, id },
        tab: "contract" as const,
        documentId: id,
      },
    });
    if (contractId) {
      sidebar.show(content(contractId));
      return;
    }
    sidebar.show({ busy: "계약서를 준비하는 중…" });
    setOpeningPortal(true);
    try {
      const id = await handleSave();
      if (!id) throw new Error("계약서를 저장하지 못했습니다. 저장 상태를 확인해 주세요.");
      sidebar.update(content(id));
    } catch (cause) {
      sidebar.update({ error: cause instanceof Error ? cause.message : "문서 포털을 열지 못했습니다.", retry: () => void openContractPortal() });
    } finally {
      setOpeningPortal(false);
    }
  };

  useSaveShortcut(handleSave, !editLock && portalEditorActive);

  useEffect(() => {
    if (!dirty) return;
    const timer = setTimeout(() => void handleSave(), 1000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, documentSnapshot]);

  useEffect(() => {
    if (!isModal || !registerRequestClose) return;
    registerRequestClose?.(async () => {
      if (pendingSaveRef.current) await pendingSaveRef.current.task;
      if (editLock || latestSnapshotRef.current === savedSnapshotRef.current) onClose?.();
      else setCloseConfirmOpen(true);
    });
    return () => registerRequestClose(null);
  }, [isModal, registerRequestClose, onClose, editLock]);

  const saveStatusText = autosaveStatus === "error" ? saveFailureNotice
    : autosaveStatus === "saving" ? "저장 중..."
    : dirty ? "저장하지 않은 변경사항이 있습니다."
    : autosaveStatus === "saved" ? "저장됨" : "";

  const iS: React.CSSProperties = {
    width: "100%", border: `1px solid ${C.border}`, borderRadius: 8,
    padding: "9px 12px", fontSize: 13, fontFamily: "inherit",
    background: C.surface, color: C.txt, outline: "none",
  };

  if (error && !quote) return (
    <div style={{ padding: 40, textAlign: "center", color: C.orange }}>{error}</div>
  );

  if (!quote) return (
    <div style={{ padding: 60, textAlign: "center", color: C.muted }}>
      <div style={{ fontSize: 32, marginBottom: 12 }}>📋</div>
      견적 데이터를 불러오는 중...
    </div>
  );

  // depositRate가 채팅으로 바뀌었으면(update_contract_terms) 그 비율로, 아니면 견적에서
  // 물려받은 금액을 그대로 쓴다 — buildContractHtml()의 같은 계산과 동일한 원칙.
  const effectiveDepositRate = quote.depositRate ?? Math.round(((quote.depositAmount || 0) / (quote.totalAmount || 1)) * 100);
  const { depositAmount: effectiveDeposit, balanceAmount: effectiveBalance } = quote.depositRate != null
    ? computeContractDeposit(quote.totalAmount, quote.depositRate)
    : { depositAmount: quote.depositAmount, balanceAmount: quote.balanceAmount };

  const portalButton = sidebar && <Button icon={<FolderOpen size={15} />} aria-controls={sidebar.id} aria-expanded={sidebar.expanded}
    disabled={openingPortal && !sidebar.expanded} onClick={() => sidebar.expanded ? sidebar.close() : void openContractPortal()}>문서 포털</Button>;

  return (
    <>
      {customerChoice}
    <div
      className={`contract-app ${styles.window}${brand === "jakeimage" ? " contract-app--jakeimage" : ""}`}
      style={isModal ? { width: "100%", height: "100%", minHeight: 0, overflowY: "auto", overscrollBehavior: "contain", background: C.bg, fontFamily: "'NanumSquare', 'Noto Sans KR', sans-serif" } : { minHeight: "100vh", background: C.bg, fontFamily: "'NanumSquare', 'Noto Sans KR', sans-serif" }}
    >

      {isModal ? (
        <div style={{ padding: "8px 20px", fontSize: 11.5, fontWeight: 700, color: autosaveStatus === "error" ? "#DC2626" : "#5a7470" }}>
          {saveStatusText}
        </div>
      ) : null}

      {sourceQuoteApproved === false ? (
        <div role="status" style={{ margin: "0 20px 12px", padding: "11px 14px", borderRadius: 10, border: "1px solid rgba(232,93,44,.28)", background: "#FFF6F1", color: "#9A3B1D", fontSize: 12.5, fontWeight: 800 }}>
          ⚠️ 확정된 견적이 없어 최근 초안으로 채웠습니다. 금액을 확인해주세요.
        </div>
      ) : null}

      {/* NAV */}
      {(() => {
        const actionButtons = (
          <>
            {isModal ? null : (
              <button onClick={() => window.history.back()} className="pc-header-back">
                ← 견적서로
              </button>
            )}
            <button onClick={handleSave} disabled={saveState === "saving" || !!editLock} className="pc-btn pc-btn--sm"
              style={{
                borderColor: saveState === "saved" ? "#22C55E" : saveState === "error" ? C.orange : undefined,
                color: saveState === "saved" ? "#16a34a" : saveState === "error" ? C.orange : undefined,
              }}>
              {saveState === "saving" ? "저장 중..." : saveState === "saved" ? "✓ 저장됨" : saveState === "error" ? "✕ 저장 실패" : "저장 (⌘S)"}
            </button>
            {portalButton}
            <div style={{ position: "relative" }}>
              <button onClick={() => setShowDownloadMenu((v) => !v)} disabled={pdfGenerating} className="pc-btn pc-btn--primary pc-btn--sm">
                {pdfGenerating ? "PDF 생성 중..." : "다운로드 ▾"}
              </button>
              {showDownloadMenu && (
                <div style={{
                  position: "absolute", top: "100%", right: 0, marginTop: 4, zIndex: 30,
                  background: "#fff", border: `1px solid ${C.border}`, borderRadius: 10,
                  boxShadow: "0 12px 30px rgba(21,88,85,.14)", minWidth: 120, overflow: "hidden",
                }}>
                  <button type="button" onClick={() => { setShowDownloadMenu(false); void downloadPdf(); }}
                    style={{ display: "block", width: "100%", padding: "10px 14px", border: 0, background: "transparent", cursor: "pointer", fontSize: 13, fontWeight: 700, color: C.teal, textAlign: "left" }}>
                    PDF
                  </button>
                  <button type="button" onClick={() => { setShowDownloadMenu(false); void downloadExcel(); }}
                    style={{ display: "block", width: "100%", padding: "10px 14px", border: 0, borderTop: `1px solid ${C.border}`, background: "transparent", cursor: "pointer", fontSize: 13, fontWeight: 700, color: C.teal, textAlign: "left" }}>
                    Excel
                  </button>
                </div>
              )}
            </div>
            <button onClick={completeContractStep} disabled={completeState === "completing" || contractCoreCompleted} className="pc-btn pc-btn--sm"
              style={{
                background: contractCoreCompleted || completeState === "done" ? undefined : "#155855",
                color: contractCoreCompleted || completeState === "done" ? "#16a34a" : "#fff",
                borderColor: completeState === "error" ? C.orange : undefined,
              }}>
              {contractCoreCompleted ? "✓ 최종완료됨" : completeState === "completing" ? "최종완료 처리 중..." : completeState === "done" ? "✓ 최종완료됨" : completeState === "error" ? "✕ 완료 실패" : "최종완료"}
            </button>
            <button onClick={publishToPortal} disabled={publishState === "publishing"} className="pc-btn pc-btn--secondary pc-btn--sm"
              style={{
                borderColor: publishState === "done" ? "#22C55E" : publishState === "error" ? C.orange : undefined,
                color: publishState === "done" ? "#16a34a" : publishState === "error" ? C.orange : undefined,
              }}>
              {publishState === "publishing" ? "공개 중..." : publishState === "done" ? "✓ 공개됨(링크 복사됨)" : publishState === "error" ? "✕ 공개 실패" : "포털 공개"}
            </button>
          </>
        );
        return isDesktopWindow ? null : isModal ? (
          <header className="pc-header">
            <div className="pc-header-left">
              <div className="pc-header-brand">
                <img src={cfg.logo} alt={cfg.label} className="pc-header-logo" />
                <span className="pc-header-title">{cfg.headerTitle}</span>
              </div>
            </div>
            <div className="pc-header-actions">{actionButtons}</div>
          </header>
        ) : (
          <GlobalHeader title={cfg.headerTitle} description="촬영 패키지와 옵션을 확정한 계약서를 생성합니다." pageActions={actionButtons} />
        );
      })()}

      <div className={styles.workspace}>

        {/* 계약서 미리보기 */}
        <div className={`pc-card ${styles.preview}`}>
          <div style={{ background: C.mint, padding: "12px 20px", borderBottom: `1px solid ${C.border}`,
                         display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: C.teal }}>계약서 미리보기</div>
            <div style={{ fontSize: 11, color: C.muted }}>미리보기 내용 그대로 PDF 생성</div>
            {isDesktopWindow && portalButton}
          </div>
          <ContractDocumentPreview html={contractHtml} />
        </div>

        {/* 오른쪽: 액션 패널 */}
        <div className={styles.sidePanel}>
          <ContractTermsEditor brand={brand} quote={quote} defaultDepositRate={effectiveDepositRate}
            editLock={editLock} onChange={changeQuote} />
          {customerSignature && <section className="pc-card pc-card--padded" aria-label="고객 서명 결과">
            <strong>고객 서명 완료</strong>
            <p>{customerSignature.signerName} · {new Date(customerSignature.signedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}</p>
            <button type="button" className="pc-btn pc-btn--secondary pc-btn--sm" disabled={pdfGenerating} onClick={() => void downloadPdf()}>서명본 PDF 다운로드</button>
          </section>}

          {/* 견적 요약 */}
          <div style={{ background: C.teal, borderRadius: 14, padding: "16px 18px", color: "#fff" }}>
            <div style={{ fontSize: 11, opacity: .7, marginBottom: 6 }}>계약 금액</div>
            <div style={{ fontSize: 24, fontWeight: 700, marginBottom: 10 }}>{fmt(quote.totalAmount)}원</div>
            <div className="pc-mobile-form-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <div style={{ background: "rgba(255,255,255,.12)", borderRadius: 8, padding: "8px 10px" }}>
                <div style={{ fontSize: 9, opacity: .7, marginBottom: 2 }}>선금 ({effectiveDepositRate}%)</div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{fmt(effectiveDeposit)}원</div>
              </div>
              <div style={{ background: "rgba(255,255,255,.12)", borderRadius: 8, padding: "8px 10px" }}>
                <div style={{ fontSize: 9, opacity: .7, marginBottom: 2 }}>잔금 ({100 - effectiveDepositRate}%)</div>
                <div style={{ fontSize: 13, fontWeight: 700 }}>{fmt(effectiveBalance)}원</div>
              </div>
            </div>
          </div>

          {/* 계약 고객 정보 */}
          <div className="pc-card pc-card--padded">
            <div style={{ fontSize: 12, fontWeight: 700, color: C.teal, marginBottom: 10 }}>
              {brand === "jakeimage" ? `🏢 ${cfg.clientPartyTitle} 정보` : `🏥 ${cfg.clientPartyTitle} 정보`}
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div>
                <label style={{ fontSize: 10, fontWeight: 700, color: C.muted, display: "block", marginBottom: 3 }}>
                  {cfg.entityLabel}
                </label>
                <input value={quote.hospitalName} readOnly={!!editLock} onChange={e => updateQuote("hospitalName", e.target.value)}
                  placeholder={cfg.label} style={iS}/>
              </div>
              <div>
                <label style={{ fontSize: 10, fontWeight: 700, color: C.muted, display: "block", marginBottom: 3 }}>
                  {cfg.directorLabel}
                </label>
                <input value={quote.contactName} readOnly={!!editLock} onChange={e => updateQuote("contactName", e.target.value)}
                  placeholder="정연호" style={iS}/>
              </div>
              <div>
                <label style={{ fontSize: 10, fontWeight: 700, color: C.muted, display: "block", marginBottom: 3 }}>
                  사업자번호
                </label>
                <input value={quote.businessNumber || ""} readOnly={!!editLock} onChange={e => updateQuote("businessNumber", e.target.value)}
                  placeholder="000-00-00000" style={iS}/>
              </div>
              <div>
                <label style={{ fontSize: 10, fontWeight: 700, color: C.muted, display: "block", marginBottom: 3 }}>
                  연락처
                </label>
                <input value={quote.phone} readOnly={!!editLock} onChange={e => updateQuote("phone", e.target.value)}
                  placeholder="010-0000-0000" style={iS}/>
              </div>
              <div>
                <label style={{ fontSize: 10, fontWeight: 700, color: C.muted, display: "block", marginBottom: 3 }}>
                  이메일
                </label>
                <input value={quote.email} readOnly={!!editLock} onChange={e => updateQuote("email", e.target.value)}
                  placeholder={cfg.emailPlaceholder} style={iS}/>
              </div>
            </div>
          </div>

          {/* 서명 */}
          <div className="pc-card pc-card--padded">
            <div style={{ fontSize: 12, fontWeight: 700, color: C.teal, marginBottom: 8 }}>✍️ {cfg.label} 서명</div>
            <div style={{ fontSize: 11, color: C.muted, lineHeight: 1.6, marginBottom: 10 }}>
              {editLock || "아래 칸에 직접 서명하면 계약서와 PDF에 바로 반영됩니다."}
            </div>
            <canvas
              ref={signatureCanvasRef}
              width={520}
              height={180}
              onPointerDown={startSignature}
              onPointerMove={drawSignature}
              onPointerUp={finishSignature}
              onPointerLeave={finishSignature}
              onPointerCancel={finishSignature}
              style={{
                width: "100%",
                aspectRatio: "520 / 180",
                border: `1px dashed ${C.border}`,
                borderRadius: 10,
                background: "#fff",
                touchAction: "none",
                display: "block"
              }}
            />
            <button
              type="button"
              onClick={clearSignature}
              disabled={!!editLock}
              className="pc-btn pc-btn--secondary pc-btn--sm"
              style={{ width: "100%", marginTop: 8 }}
            >
              서명 지우기
            </button>
          </div>

          {/* PDF/Excel 다운로드 */}
          <div className="pc-card pc-card--padded">
            <div style={{ fontSize: 12, fontWeight: 700, color: C.teal, marginBottom: 8 }}>📄 다운로드</div>
            <div style={{ fontSize: 11, color: C.muted, lineHeight: 1.7, marginBottom: 12 }}>
              계약서 미리보기 내용 그대로 PDF,<br/>계약 내역은 Excel로 받을 수 있습니다.
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => void downloadPdf()} disabled={pdfGenerating}
                className="pc-btn pc-btn--primary" style={{ flex: 1 }}>
                {pdfGenerating ? "PDF 생성 중..." : "PDF"}
              </button>
              <button onClick={downloadExcel}
                className="pc-btn pc-btn--secondary" style={{ flex: 1 }}>
                Excel
              </button>
            </div>
          </div>

          {sidebar && !sidebar.expanded && <div style={{ background: mailingQueued ? C.mint : "#F8FAFA", border: `1px solid ${mailingQueued ? C.teal : C.border}`, borderRadius: 14, padding: "14px 18px" }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: C.teal, marginBottom: 6 }}>📬 올리비아 메일링</div>
            {mailingNotice ? (
              <div style={{ fontSize: 12, color: C.teal, fontWeight: 700 }}>{mailingNotice}</div>
            ) : (
              <div style={{ fontSize: 11, color: C.muted, lineHeight: 1.7 }}>
                문서 포털에서 연결된 문서를 선택하고 고객에게 확인 링크를 보낼 수 있습니다.
              </div>
            )}
          </div>}

        </div>
      </div>
      {isDesktopWindow ? (
        <div style={{ position: "sticky", bottom: 0, zIndex: 20 }}>
          {autosaveStatus === "error" ? (
            <div role="alert" style={{ margin: "0 20px 8px", border: "1px solid #efb7aa", borderLeft: "4px solid #c43c2a", borderRadius: 8, padding: "9px 12px", background: "#fff4f1", color: "#9e321f", fontSize: 12, fontWeight: 700, lineHeight: 1.55 }}>
              {saveFailureNotice}
            </div>
          ) : null}
          {showDownloadMenu ? (
            <div style={{
              position: "absolute", bottom: "100%", right: 20, marginBottom: 4, zIndex: 30,
              background: "#fff", border: `1px solid ${C.border}`, borderRadius: 10,
              boxShadow: "0 12px 30px rgba(21,88,85,.14)", minWidth: 120, overflow: "hidden",
            }}>
              <button type="button" onClick={() => { setShowDownloadMenu(false); void downloadPdf(); }}
                style={{ display: "block", width: "100%", padding: "10px 14px", border: 0, background: "transparent", cursor: "pointer", fontSize: 13, fontWeight: 700, color: C.teal, textAlign: "left" }}>
                PDF
              </button>
              <button type="button" onClick={() => { setShowDownloadMenu(false); void downloadExcel(); }}
                style={{ display: "block", width: "100%", padding: "10px 14px", border: 0, borderTop: `1px solid ${C.border}`, background: "transparent", cursor: "pointer", fontSize: 13, fontWeight: 700, color: C.teal, textAlign: "left" }}>
                Excel
              </button>
            </div>
          ) : null}
          <ActionBar
            status={saveStatusText}
            actions={[
              { key: "save", label: saveState === "saving" ? "저장 중..." : saveState === "saved" ? "✓ 저장됨" : "저장 (⌘S)", onClick: () => void handleSave(), disabled: saveState === "saving" || !!editLock },
              { key: "download", label: pdfGenerating ? "PDF 생성 중..." : "다운로드", onClick: () => setShowDownloadMenu((value) => !value), disabled: pdfGenerating },
              { key: "complete", label: contractCoreCompleted ? "✓ 최종완료됨" : completeState === "completing" ? "완료 처리 중..." : "최종완료", onClick: () => void completeContractStep(), disabled: completeState === "completing" || contractCoreCompleted },
              { key: "publish", label: publishState === "publishing" ? "공개 중..." : publishState === "done" ? "✓ 공개됨" : "포털 공개", onClick: () => void publishToPortal(), disabled: publishState === "publishing", variant: !sidebar || sidebar.expanded ? "secondary" : "primary" },
            ]}
          />
        </div>
      ) : null}
    </div>
    {isModal && closeConfirmOpen && typeof document !== "undefined" ? createPortal(
      <div className="pcrm-dialog-backdrop" onMouseDown={(event) => event.target === event.currentTarget && setCloseConfirmOpen(false)}>
        <div style={{ width: "min(420px, calc(100vw - 24px))", background: "#fff", borderRadius: 16, padding: 24, position: "relative" }}>
          <ModalCloseButton onClick={() => setCloseConfirmOpen(false)} absolute />
          <h3 style={{ margin: "0 0 8px", paddingRight: 36, fontSize: 15, fontWeight: 600, color: "#155855" }}>저장하지 않은 변경사항이 있습니다.</h3>
          <p style={{ margin: "0 0 18px", fontSize: 12.5, color: "#5a7470" }}>계속 작성하시겠습니까, 아니면 저장 후 닫으시겠습니까?</p>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <button type="button" onClick={() => setCloseConfirmOpen(false)}
              style={{ height: 40, borderRadius: 9, border: "1px solid rgba(21,88,85,.12)", background: "#fff", color: "#155855", fontWeight: 800, cursor: "pointer" }}>
              계속 작성
            </button>
            <button type="button" onClick={async () => { if (await handleSave()) { setCloseConfirmOpen(false); onClose?.(); } }}
              style={{ height: 40, borderRadius: 9, border: "none", background: "#155855", color: "#fff", fontWeight: 800, cursor: "pointer" }}>
              임시 저장 후 닫기
            </button>
            <button type="button" onClick={() => { setCloseConfirmOpen(false); onClose?.(); }}
              style={{ height: 40, borderRadius: 9, border: "1px solid rgba(216,70,52,.3)", background: "#fff", color: "#D84634", fontWeight: 800, cursor: "pointer" }}>
              저장하지 않고 닫기
            </button>
          </div>
        </div>
      </div>,
      document.body,
    ) : null}
    </>
  );
}
