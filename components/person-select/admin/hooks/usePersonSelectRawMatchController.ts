"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { resolveRemoteJobResult, useRemoteJobPoller } from "@/components/person-select/admin/hooks/useRemoteJobPoller";
import { usePersonSelectRawConnection } from "@/components/person-select/admin/hooks/usePersonSelectRawConnection";
import type { PersonSelectAdminData } from "@/lib/person-select/adminData";
import {
  PERSON_SELECT_RAW_LABEL_NAMES,
  resolvePersonSelectRawMatchPathPlan,
  type PersonSelectRawLabelNames,
  type PersonSelectRawMatchSource,
} from "@/lib/person-select/rawMatch";
import { resolvePersonSelectAdminRawMatchModel } from "@/lib/person-select/rawMatchAdmin";
import { PERSON_SELECT_RAW_COPY_SOURCES, type PersonSelectRawCopySource } from "@/lib/person-select/rawCopyResult";
import { readApiResponse } from "@/lib/http/apiResponse";

function rememberRawCopy(key: string, job: { id: string; source: PersonSelectRawCopySource } | null) {
  try {
    if (job) localStorage.setItem(key, JSON.stringify(job));
    else localStorage.removeItem(key);
  } catch (error) {
    console.warn("[person-select] RAW 매칭 작업 번호를 기억하지 못했습니다.", error);
  }
}

export function usePersonSelectRawMatchController({
  eventId,
  data,
  isShared,
  onLinked,
  load,
  saveMarks,
  setMessage,
}: {
  eventId: string;
  data: PersonSelectAdminData | null;
  isShared: boolean;
  onLinked: (path: string) => void;
  load: () => Promise<void>;
  /** 화면에서 방금 고친 별점·컬러를 먼저 저장한다. 저장하지 못하면 false. */
  saveMarks: () => Promise<boolean>;
  setMessage: (message: string) => void;
}) {
  const [rawRunError, setRawRunError] = useState("");
  const rawConnection = usePersonSelectRawConnection({
    eventId, path: data?.event.source_relative_path || null,
    onLinked: (path) => {
      setRawRunError("");
      onLinked(path);
    },
  });
  const { workerOnline } = rawConnection;
  const [rawJobId, setRawJobId] = useState("");
  const enqueueing = useRef(false);
  const [rawStarting, setRawStarting] = useState(false);
  const [rawResult, setRawResult] = useState<Record<string, unknown> | null>(null);
  const [rawDialogOpen, setRawDialogOpen] = useState(false);
  const [rawPanelOpen, setRawPanelOpen] = useState(false);
  const [rawPickedPaths, setRawPickedPaths] = useState<string[]>([]);
  const [rawUsesPicked, setRawUsesPicked] = useState(false);
  const [rawCopyJob, setRawCopyJob] = useState<{ eventId: string; id: string; source: PersonSelectRawCopySource } | null>(null);
  const [rawSource, setRawSource] = useState<PersonSelectRawMatchSource>("submitted");
  const [rawLabelNames, setRawLabelNames] = useState<PersonSelectRawLabelNames>({ ...PERSON_SELECT_RAW_LABEL_NAMES });
  const [rawReviewerScope, setRawReviewerScope] = useState("all");
  const rawOptionsLoadedRef = useRef(false);
  const rawOptionsSkipFirstWriteRef = useRef(true);
  const rawSourceSavedRef = useRef(false);

  useEffect(() => {
    rawOptionsLoadedRef.current = false;
    rawOptionsSkipFirstWriteRef.current = true;
    rawSourceSavedRef.current = false;
    try {
      const raw = localStorage.getItem(`olivia-person-select-raw-options:${eventId}`);
      const stored = JSON.parse(raw ?? "{}") as {
        source?: PersonSelectRawMatchSource;
        labelNames?: Partial<Record<"6" | "7" | "8" | "9", string>>;
      };
      if (stored.source === "submitted" || stored.source === "current") {
        setRawSource(stored.source);
        rawSourceSavedRef.current = true;
      }
      if (stored.labelNames) setRawLabelNames({
        6: stored.labelNames[6]?.trim() || PERSON_SELECT_RAW_LABEL_NAMES[6],
        7: stored.labelNames[7]?.trim() || PERSON_SELECT_RAW_LABEL_NAMES[7],
        8: stored.labelNames[8]?.trim() || PERSON_SELECT_RAW_LABEL_NAMES[8],
        9: stored.labelNames[9]?.trim() || PERSON_SELECT_RAW_LABEL_NAMES[9],
      });
    } catch {
      // 브라우저 저장소가 막힌 환경에서도 기본값으로 계속 진행한다.
    } finally {
      rawOptionsLoadedRef.current = true;
    }
  }, [eventId]);

  useEffect(() => {
    if (!rawOptionsLoadedRef.current) return;
    if (rawOptionsSkipFirstWriteRef.current) {
      rawOptionsSkipFirstWriteRef.current = false;
      return;
    }
    try {
      localStorage.setItem(
        `olivia-person-select-raw-options:${eventId}`,
        JSON.stringify({ source: rawSource, labelNames: rawLabelNames }),
      );
    } catch {
      // 저장소 접근 실패는 실행 자체를 막지 않는다.
    }
  }, [eventId, rawLabelNames, rawSource]);

  useRemoteJobPoller({
    jobId: rawJobId,
    label: "RAW 매칭 상태",
    onTerminal: async (job) => {
      setRawJobId("");
      setRawResult(resolveRemoteJobResult(job));
      await load();
    },
  });

  // RAW 복사·이동은 화면을 닫아도 Mac Studio에서 끝까지 진행되므로, 다시 열었을 때 이어서 결과를 남긴다.
  const rawCopyKey = `olivia-person-select-raw-copy:${eventId}`;
  useEffect(() => {
    setRawPanelOpen(false);
    setRawCopyJob(null);
    try {
      const stored = JSON.parse(localStorage.getItem(rawCopyKey) ?? "null") as { id?: unknown; source?: unknown } | null;
      const source = PERSON_SELECT_RAW_COPY_SOURCES.find((value) => value === stored?.source);
      if (typeof stored?.id === "string" && source) setRawCopyJob({ eventId, id: stored.id, source });
    } catch {
      // 저장소를 읽지 못하면 이번 화면에서 시작한 작업만 기록한다.
    }
  }, [eventId, rawCopyKey]);
  const trackRawCopy = useCallback((id: string, source: PersonSelectRawCopySource) => {
    setRawCopyJob({ eventId, id, source });
    rememberRawCopy(rawCopyKey, { id, source });
  }, [eventId, rawCopyKey]);
  useRemoteJobPoller({
    jobId: rawCopyJob?.eventId === eventId ? rawCopyJob.id : "",
    label: "RAW 매칭 상태",
    onTerminal: async (job) => {
      if (!rawCopyJob) return;
      if (job.status === "COMPLETED") {
        const response = await fetch(`/api/person-select/${eventId}/raw-copy-result`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobId: rawCopyJob.id, source: rawCopyJob.source }),
        });
        // 서버가 잠시 멈춘 것이면 다음 확인 때 다시 남긴다.
        if (response.status >= 500) throw new Error("RAW 매칭 결과를 남기지 못했습니다.");
      }
      rememberRawCopy(rawCopyKey, null);
      setRawCopyJob((current) => current?.id === rawCopyJob.id ? null : current);
      setRawResult(null);
      await load();
    },
  });

  const rawMatchModel = useMemo(() => resolvePersonSelectAdminRawMatchModel({
    data,
    isShared,
    source: rawSource,
    reviewerScope: rawReviewerScope,
  }), [data, isShared, rawReviewerScope, rawSource]);
  const rawPreview = rawMatchModel.preview;
  const rawSubmittedAll = rawMatchModel.submittedAll;
  const rawCurrentAll = rawMatchModel.currentAll;
  const hasRawSelection = rawMatchModel.hasSelection;
  const rawPanelScope = useMemo(() => rawUsesPicked
    ? { source: "picked" as const, paths: rawPickedPaths, excludedCount: 0 }
    : {
        source: rawSource,
        paths: rawPreview.targets.map((target) => target.sourceRelPath || target.originalFileName),
        excludedCount: rawSource === "submitted" ? rawPreview.customerScope?.draftCount ?? rawPreview.currentUnsubmittedCount : 0,
      }, [rawPickedPaths, rawPreview, rawSource, rawUsesPicked]);
  const rawBusy = rawStarting || Boolean(rawJobId) || rawConnection.linking;
  const rawDisabledReason = !hasRawSelection
    ? "고른 사진이 없어요."
    : workerOnline === null
      ? "Mac Studio 상태를 확인하고 있어요."
      : !workerOnline
        ? "Mac Studio 연결을 확인해 주세요."
        : !data?.event.source_relative_path
          ? "로우 셀렉에서 JPG 폴더를 연결하세요."
          : "";
  // 폴더 연결과 Mac Studio 재확인은 실행 전 확인 창에서 처리한다.
  const rawDisabled = rawBusy || !hasRawSelection;
  const rawPathPlan = resolvePersonSelectRawMatchPathPlan(data?.event.source_relative_path ?? "");
  const displayedRawResult = rawResult ?? data?.event.raw_match_result ?? null;

  function prepareRawSource() {
    const defaultSource = rawSubmittedAll.targets.length === 0 && rawCurrentAll.targets.length > 0 ? "current" : "submitted";
    if (!rawSourceSavedRef.current) setRawSource(defaultSource);
    setRawReviewerScope("all");
  }

  function openRawPanel(pickedPaths: string[] = []) {
    prepareRawSource();
    setRawPickedPaths(pickedPaths);
    setRawUsesPicked(pickedPaths.length > 0);
    setRawPanelOpen(true);
  }

  function changeRawPanelSource(source: PersonSelectRawCopySource) {
    setRawUsesPicked(source === "picked");
    if (source !== "picked") changeRawSource(source);
  }

  function openRawMatchDialog() {
    prepareRawSource();
    rawConnection.clearError();
    setRawRunError("");
    void rawConnection.checkWorker();
    setRawDialogOpen(true);
  }

  function changeRawSource(source: PersonSelectRawMatchSource) {
    rawSourceSavedRef.current = true;
    setRawRunError("");
    setRawSource(source);
  }

  async function startRawMatch(clearMark = false) {
    if (enqueueing.current || rawBusy) return;
    if (!clearMark && (!rawDialogOpen || rawConnection.picker || rawConnection.error ||
      rawDisabledReason || rawPreview.targets.length === 0)) return;
    setRawRunError("");
    enqueueing.current = true;
    setRawStarting(true);
    setMessage("");
    if (!clearMark && !await saveMarks()) {
      enqueueing.current = false;
      setRawStarting(false);
      setRawRunError("방금 고친 별점·컬러를 저장하지 못해 시작하지 않았습니다. 다시 시도해 주세요.");
      return;
    }
    setRawResult(null);
    const payload = {
      event_id: eventId,
      mode: "mark",
      source: rawSource,
      labelNames: rawLabelNames,
      ...(clearMark ? { clear_mark: true } : {}),
      ...(isShared && rawReviewerScope !== "all" ? { reviewerIds: [rawReviewerScope] } : {}),
    };
    let body: { job?: { id?: string }; id?: string };
    try {
      const response = await fetch("/api/remote-jobs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "PERSON_SELECT_RAW_MATCH", payload }),
      });
      body = await readApiResponse(response, "로우 셀렉");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "로우 셀렉을 시작하지 못했습니다.";
      if (clearMark) setMessage(message);
      else {
        setRawRunError(message);
        void rawConnection.checkWorker();
      }
      return;
    } finally {
      enqueueing.current = false;
      setRawStarting(false);
    }
    setRawDialogOpen(false);
    setRawJobId(body.job?.id || body.id || "");
    setRawResult({
      message: clearMark
        ? "로우 셀렉 표시를 이전 값으로 복원하고 있어요."
        : "고객 별점과 컬러를 원본 RAW의 XMP에 기록하고 있어요.",
    });
  }

  return {
    rawConnection,
    rawRunError,
    rawDialogOpen,
    setRawDialogOpen,
    rawPanelOpen,
    setRawPanelOpen,
    openRawPanel,
    rawPanelScope,
    rawPickedCount: rawPickedPaths.length,
    changeRawPanelSource,
    trackRawCopy: (jobId: string) => trackRawCopy(jobId, rawPanelScope.source),
    rawSource,
    changeRawSource,
    rawLabelNames,
    setRawLabelNames,
    rawReviewerScope,
    setRawReviewerScope,
    rawPreview,
    rawBusy,
    rawDisabledReason,
    rawDisabled,
    rawPathPlan,
    displayedRawResult,
    rawResult,
    openRawMatchDialog,
    startRawMatch,
  };
}
