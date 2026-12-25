import { NextRequest } from "next/server";
import { NAS_RECOVERED_TEXT, saveNasChatLine } from "@/lib/olivia/nasRecovery";
import { parseWorkerSelfCheck } from "@/lib/remote-jobs/selfCheck";
import { authorizeWorker, getConfiguredWorkerId } from "@/lib/remoteWorkerAuth";
import { getSupabaseAdmin } from "@/lib/supabase";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 워커의 자가 점검 결과를 저장한다. 워커가 NAS를 다시 연결했으면 채팅에 한 줄 남긴다. */
export async function POST(request: NextRequest) {
  const workerId = authorizeWorker(request);
  if (!workerId) return Response.json({ ok: false, error: "Unauthorized worker" }, { status: 401 });
  const check = parseWorkerSelfCheck(await request.json().catch(() => null));
  if (!check) return Response.json({ ok: false, error: "점검 결과의 형식이 올바르지 않습니다." }, { status: 400 });
  try {
    const db = getSupabaseAdmin();
    const previous = await db.from("remote_workers").select("self_check").eq("worker_id", workerId).maybeSingle();
    const known = parseWorkerSelfCheck(previous.data?.self_check)?.nas.recoveredOutage ?? null;
    const { recoveredOutage } = check.nas;
    if (recoveredOutage && recoveredOutage !== known && workerId === getConfiguredWorkerId()) {
      await saveNasChatLine(db, `recovered:${recoveredOutage}`, NAS_RECOVERED_TEXT).catch((error) => {
        console.error("[worker/self-check] 채팅 기록 실패", error);
        // 다음 점검에서 다시 남기게, 아직 알리지 않은 것으로 저장한다.
        check.nas.recoveredOutage = known;
      });
    }
    // last_seen_at은 작업을 가져가는 폴링만 바꾼다. 점검이 돈다고 워커가 돈다고 하지 않는다.
    const { error } = await db.from("remote_workers").upsert({
      worker_id: workerId, nas_connected: check.nas.connected, self_check: check, updated_at: new Date().toISOString(),
    }, { onConflict: "worker_id" });
    if (error) throw new Error(error.message);
    return Response.json({ ok: true });
  } catch (error) {
    console.error("[worker/self-check]", error);
    return Response.json({ ok: false, error: "점검 결과를 저장하지 못했습니다." }, { status: 500 });
  }
}
