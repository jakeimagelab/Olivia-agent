"use client";

import { useCallback, useRef, useState } from "react";

import { resolveRemoteJobResult, useRemoteJobPoller } from "@/components/person-select/admin/hooks/useRemoteJobPoller";
import { useRemoteUploadCancellation } from "@/components/person-select/admin/hooks/useRemoteUploadCancellation";
import { readApiResponse } from "@/lib/http/apiResponse";
import type { PersonSelectDeliveryKind, PersonSelectDeliveryMode } from "@/lib/person-select/gallery";

export function personSelectDeliveryAssignmentPayload(isShared: boolean, value: string) {
  return isShared ? { groupLabel: value } : { personId: value };
}

export function personSelectDeliveryOwnerPayload(action: "reopen" | "extend", personId?: string) {
  return action === "reopen" ? { action: "reopen", personId } : { personId };
}

export function usePersonSelectDeliveryImportController({
  eventId,
  isShared,
  deliveryMode,
  path,
  load,
  setMessage,
}: {
  eventId: string;
  isShared: boolean;
  deliveryMode?: PersonSelectDeliveryMode;
  path: string;
  load: () => Promise<void>;
  setMessage: (message: string) => void;
}) {
  const [deliveryJobId, setDeliveryJobId] = useState("");
  const [deliveryResult, setDeliveryResult] = useState<Record<string, unknown> | null>(null);
  const [deliveryAssignments, setDeliveryAssignments] = useState<Record<string, string>>({});
  const [deliveryKind, setDeliveryKind] = useState<PersonSelectDeliveryKind | "">("");
  const [startingDelivery, setStartingDelivery] = useState(false);
  const pendingAssignment = useRef<string | null>(null);
  const gallery = deliveryMode === "gallery";
  const deliveryBusy = startingDelivery || Boolean(deliveryJobId);
  const { cancel: cancelDeliveryImport, cancelState: deliveryCancelState } = useRemoteUploadCancellation(
    gallery ? "" : deliveryJobId,
    setMessage,
  );

  const clearAssignment = useCallback((id: string) => {
    setDeliveryAssignments((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  }, []);

  useRemoteJobPoller({
    jobId: deliveryJobId,
    label: "보정본 가져오기 상태",
    onTerminal: async (job) => {
      const canceled = !gallery && job.status === "CANCELED";
      const nextResult = canceled
        ? { ...job.result, message: "업로드를 취소했습니다. 이미 올린 사진은 보관됩니다." }
        : resolveRemoteJobResult(job, "보정본 가져오기에 실패했습니다.");
      const assigned = pendingAssignment.current;
      pendingAssignment.current = null;
      if (assigned) {
        if (job.status === "COMPLETED" && nextResult.ok !== false) {
          setDeliveryResult((current) => {
            if (!current) return nextResult;
            const unassigned = Array.isArray(current.unassigned) ? current.unassigned.filter((item) => item.deliveryId !== assigned) : [];
            return {
              ...current,
              unassigned, unassignedCount: unassigned.length,
              uploadedCount: Number(current.uploadedCount ?? 0) + Number(nextResult.uploadedCount ?? 0),
              alreadyImportedCount: Number(current.alreadyImportedCount ?? 0) + Number(nextResult.alreadyImportedCount ?? 0),
              storageOriginalCount: Number(current.storageOriginalCount ?? 0) + Number(nextResult.storageOriginalCount ?? 0),
              nasOriginalCount: Number(current.nasOriginalCount ?? 0) + Number(nextResult.nasOriginalCount ?? 0),
            };
          });
          clearAssignment(assigned);
        } else {
          const failed = Array.isArray(nextResult.failed) ? nextResult.failed[0] : null;
          setMessage(String(failed?.error || nextResult.error || job.error || "사진 연결을 마치지 못했습니다."));
        }
      } else {
        setDeliveryResult(nextResult);
      }
      if (!assigned && !canceled && job.status !== "COMPLETED") {
        setMessage(`보정본 가져오기 실패: ${String(nextResult.error ?? job.error ?? "작업 결과를 확인해 주세요.")}`);
      }
      setDeliveryJobId("");
      await load();
    },
  });

  const queueDeliveryImport = useCallback(async (payload: Record<string, unknown>) => {
    const response = await fetch(`/api/person-select/${eventId}/deliveries/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await readApiResponse<{ job?: { id?: string } }>(response, "사진 가져오기");
    if (!body.job?.id) throw new Error("가져오기 작업을 시작하지 못했습니다.");
    setDeliveryJobId(body.job.id);
  }, [eventId]);

  const startDeliveryImport = useCallback(async () => {
    if (deliveryBusy) return;
    if (!path) {
      setMessage("Mac Studio의 보정본 폴더를 선택해 주세요.");
      return;
    }
    if (gallery && !deliveryKind) {
      setMessage("올릴 사진의 종류를 먼저 선택해 주세요.");
      return;
    }
    setMessage("");
    setDeliveryResult(null);
    setStartingDelivery(true);
    try {
      await queueDeliveryImport({
        sourcePath: path,
        ...(gallery ? { deliveryKind } : {}),
      });
      setDeliveryResult({ message: gallery ? "행사 사진을 올리고 있어요." : "보정본 원본과 미리보기를 안전하게 올리고 있어요." });
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "보정본 가져오기를 시작하지 못했습니다.");
    } finally {
      setStartingDelivery(false);
    }
  }, [deliveryBusy, deliveryKind, gallery, path, queueDeliveryImport, setMessage]);

  const assignDelivery = useCallback(async (deliveryId: string) => {
    if (gallery && deliveryBusy) return;
    const value = deliveryAssignments[deliveryId]?.trim() ?? "";
    if (!value) {
      setMessage(isShared ? "연결할 폴더 이름을 입력해 주세요." : "연결할 고객을 선택해 주세요.");
      return;
    }
    if (gallery) {
      setMessage("");
      setStartingDelivery(true);
      pendingAssignment.current = deliveryId;
      try {
        await queueDeliveryImport({
          sourcePath: deliveryResult?.sourcePath,
          deliveryKind: deliveryResult?.galleryKind,
          assignment: { relativePath: deliveryId, personId: value },
        });
      } catch (cause) {
        pendingAssignment.current = null;
        setMessage(cause instanceof Error ? cause.message : "사진 연결을 시작하지 못했습니다.");
      } finally {
        setStartingDelivery(false);
      }
      return;
    }
    try {
      const response = await fetch(`/api/person-select/${eventId}/deliveries/${deliveryId}/assign`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(personSelectDeliveryAssignmentPayload(isShared, value)),
      });
      await readApiResponse(response, "보정본 연결");
      clearAssignment(deliveryId);
      await load();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "보정본 연결을 저장하지 못했습니다.");
    }
  }, [clearAssignment, deliveryAssignments, deliveryBusy, deliveryResult, eventId, gallery, isShared, load, queueDeliveryImport, setMessage]);

  const changeDeliveryOwner = useCallback(async (action: "reopen" | "extend", personId?: string) => {
    try {
      const endpoint = action === "reopen" ? "state" : "retention";
      const response = await fetch(`/api/person-select/${eventId}/deliveries/${endpoint}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(personSelectDeliveryOwnerPayload(action, personId)),
      });
      await readApiResponse(response, action === "reopen" ? "보정본 다시 열기" : "보관 기간 연장");
      await load();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "보정본 상태를 바꾸지 못했습니다.");
    }
  }, [eventId, load, setMessage]);

  const updateDeliveryAssignment = useCallback((deliveryId: string, value: string) => {
    setDeliveryAssignments((current) => ({ ...current, [deliveryId]: value }));
  }, []);

  return {
    deliveryJobId,
    deliveryBusy,
    deliveryKind,
    setDeliveryKind,
    deliveryResult,
    deliveryAssignments,
    startDeliveryImport,
    cancelDeliveryImport,
    deliveryCancelState,
    assignDelivery,
    changeDeliveryOwner,
    updateDeliveryAssignment,
  };
}
