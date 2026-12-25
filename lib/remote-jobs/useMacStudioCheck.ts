"use client";

import { useCallback } from "react";
import { create } from "zustand";
import { useOliviaRuntimeStatus } from "@/components/olivia-os/OliviaRuntimeStatusProvider";
import { mobileRequest, reasonOf } from "@/lib/olivia/mobile/request";
import type { MacStudioCheckKind } from "@/lib/remote-jobs/macStudioCheck";
import { refreshSharedPhotoWorkerStatus } from "@/lib/remote-jobs/useSharedPhotoWorkerStatus";

const POLL_MS = 2_000;
const WAIT_MS = 90_000;
/** 성공했다는 말을 읽을 시간을 준 뒤 목록에서 빠지게 한다. */
const DONE_VISIBLE_MS = 3_000;
/** 지난 실패 이유가 다음 끊김에 남아 보이지 않게 치운다. */
const FAILED_VISIBLE_MS = 60_000;

export type MacStudioCheckState = { phase: "idle" | "running" | "done" | "failed"; text: string };
type JobResponse = { job: { status: string; error?: string | null; result?: { connected?: boolean; reason?: string | null } | null } };

const IDLE: MacStudioCheckState = { phase: "idle", text: "" };
// 상태 패널과 대표님 확인, 모바일 어디서 눌러도 같은 진행 상황을 보여준다.
const useCheckStore = create<Record<MacStudioCheckKind, MacStudioCheckState>>(() => ({ check: IDLE, reconnect: IDLE }));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function follow(jobId: string): Promise<JobResponse["job"]> {
  const giveUpAt = Date.now() + WAIT_MS;
  while (Date.now() < giveUpAt) {
    await wait(POLL_MS);
    const { job } = await mobileRequest<JobResponse>(`/api/remote-jobs?id=${encodeURIComponent(jobId)}`);
    if (!["QUEUED", "RUNNING"].includes(job.status)) return job;
  }
  throw new Error("맥스튜디오가 다른 작업을 하고 있어요. 그 작업이 끝나면 이어서 할게요.");
}

/** 맥스튜디오 [다시 확인]과 NAS [다시 연결]. 결과는 누른 자리에서 읽을 수 있게 상태로 돌려준다. */
export function useMacStudioCheck() {
  const states = useCheckStore();
  const { refresh } = useOliviaRuntimeStatus();

  const run = useCallback(async (kind: MacStudioCheckKind) => {
    if (useCheckStore.getState()[kind].phase === "running") return;
    const set = (phase: MacStudioCheckState["phase"], text: string) => useCheckStore.setState({ [kind]: { phase, text } });
    set("running", kind === "reconnect" ? "NAS 다시 연결 중…" : "확인하는 중…");
    let connected = false;
    try {
      const request = await mobileRequest<{ jobId?: string; connected?: boolean }>("/api/system-status/self-check", { method: "POST", body: { action: kind } });
      const job = request.jobId ? await follow(request.jobId) : null;
      if (job && job.status !== "COMPLETED") throw new Error(job.error || "맥스튜디오에서 끝내지 못했어요. 다시 눌러 주세요.");
      if (kind === "reconnect" && !request.connected && job?.result?.connected !== true) throw new Error(job?.result?.reason || "NAS에 다시 연결하지 못했어요.");
      connected = kind === "reconnect";
      set("done", connected ? "✓ NAS가 다시 연결됐어요" : "방금 확인했어요");
    } catch (error) { set("failed", reasonOf(error)); }
    const done = useCheckStore.getState()[kind];
    await refreshSharedPhotoWorkerStatus({ fresh: true });
    if (connected) await wait(DONE_VISIBLE_MS);
    await refresh({ force: true });
    await wait(done.phase === "done" ? DONE_VISIBLE_MS : FAILED_VISIBLE_MS);
    if (useCheckStore.getState()[kind] === done) useCheckStore.setState({ [kind]: IDLE });
  }, [refresh]);

  return { check: states.check, reconnect: states.reconnect, recheck: () => run("check"), reconnectNas: () => run("reconnect") };
}
