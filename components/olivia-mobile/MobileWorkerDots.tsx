"use client";

import { useSharedPhotoWorkerStatus } from "@/lib/remote-jobs/useSharedPhotoWorkerStatus";
import ui from "./MobileUi.module.css";

type Tone = "ok" | "bad" | "unknown";

/** 워커가 보고한 실제 상태만 말한다. 아직 확인하지 못했으면 확인 중이라고 한다. */
export function useMobileWorkerState() {
  const { workers, state, nasTone } = useSharedPhotoWorkerStatus();
  const worker = workers[0];
  const mac: Tone = worker?.online === true ? "ok" : worker?.online === false ? "bad" : "unknown";
  const nas: Tone = nasTone === "ok" ? "ok" : nasTone === "error" ? "bad" : "unknown";
  return {
    mac, nas, reconnecting: nasTone === "reconnecting",
    macText: mac === "ok" ? `연결됨 · ${worker?.workerStatus?.toUpperCase() === "BUSY" ? "작업 중" : "대기 중"}` : mac === "bad" ? "꺼져 있어요" : state === "reconnecting" ? "상태를 확인하지 못했어요" : "확인 중",
    nasText: nas === "ok" ? "연결됨" : nas === "bad" ? "연결 안 됨" : nasTone === "reconnecting" ? "NAS 다시 연결 중" : mac === "bad" ? "확인할 수 없어요" : "확인 중",
  };
}

export function MobileWorkerDots() {
  const { mac, nas, macText, nasText } = useMobileWorkerState();
  return <div className={ui.worker} role="status" aria-label={`Mac Studio ${macText}, NAS ${nasText}`}>
    <span data-tone={mac}><i className={ui.dot} data-tone={mac} />{mac === "bad" ? "Mac 꺼짐" : "Mac"}</span>
    <span data-tone={nas}><i className={ui.dot} data-tone={nas} />{nas === "bad" ? "NAS 끊김" : "NAS"}</span>
  </div>;
}
