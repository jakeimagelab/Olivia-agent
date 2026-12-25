import { mkdir, open, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { checkNas, nasDeps, type NasDeps } from "@/lib/remote-jobs/node/nasReconnect";
import { isVolumeMounted } from "@/lib/remote-jobs/node/nasMount";
import { parseWorkerSelfCheck, SELF_CHECK_INTERVAL_MS, type WorkerDiskCheck, type WorkerNasCheck, type WorkerSelfCheck } from "@/lib/remote-jobs/selfCheck";

/** 헤르메스 게이트웨이는 맥스튜디오 안에서 이 주소로 돈다(docs/hermes-client-search-poc-setup.md). */
const HERMES_HEALTH_URL = "http://127.0.0.1:8642/health";
const REQUEST_TIMEOUT_MS = 10_000;
const LOCK_STALE_MS = 2 * 60_000;
const LOCK_WAIT_MS = 45_000;

function stateFile(name: string): string {
  const home = process.env.OLIVIA_WORKER_HOME?.trim() || path.join(homedir(), "OliviaWorker");
  return path.join(process.env.OLIVIA_WORKER_STATE_DIR?.trim() || path.join(home, "state"), name);
}

async function writeState(name: string, content: string): Promise<void> {
  const target = stateFile(name);
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, content);
  await rename(temporary, target);
}

async function readPrevious(): Promise<WorkerSelfCheck | null> {
  try { return parseWorkerSelfCheck(JSON.parse(await readFile(stateFile("self-check.json"), "utf8"))); }
  catch { return null; }
}

/** 5분 점검과 버튼이 겹쳐 NAS를 두 번 연결하지 않게 한 번에 하나만 돌린다. */
async function withLock<T>(run: () => Promise<T>): Promise<T> {
  const lock = stateFile("self-check.lock");
  await mkdir(path.dirname(lock), { recursive: true });
  const giveUpAt = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try { await (await open(lock, "wx")).close(); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const age = await stat(lock).then(({ mtimeMs }) => Date.now() - mtimeMs, () => 0);
      if (age > LOCK_STALE_MS) await rm(lock, { force: true });
      else if (Date.now() > giveUpAt) throw new Error("다른 점검이 아직 끝나지 않았어요. 잠시 뒤 다시 눌러 주세요.");
      else await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  try { return await run(); } finally { await rm(lock, { force: true }); }
}

async function hermesAnswers(): Promise<boolean> {
  try {
    const response = await fetch(HERMES_HEALTH_URL, { signal: AbortSignal.timeout(5_000) });
    // 로그인을 요구하는 답도 게이트웨이가 돌고 있다는 뜻이다.
    return response.ok || response.status === 401 || response.status === 403;
  } catch { return false; }
}

async function checkDisk(id: WorkerDiskCheck["id"], root: string | undefined): Promise<WorkerDiskCheck[]> {
  if (!root?.trim()) return [];
  const missing: WorkerDiskCheck = { id, mounted: false, freeBytes: null, totalBytes: null };
  if (!await isVolumeMounted(root.trim())) return [missing];
  try {
    const info = await statfs(root.trim());
    return [{ id, mounted: true, freeBytes: info.bavail * info.bsize, totalBytes: info.blocks * info.bsize }];
  } catch { return [missing]; }
}

async function send(check: WorkerSelfCheck): Promise<void> {
  const base = (process.env.REMOTE_API_BASE?.trim() || process.env.NEXT_PUBLIC_BASE_URL?.trim() || "").replace(/\/+$/u, "");
  const token = process.env.OLIVIA_WORKER_TOKEN?.trim() || process.env.WORKER_TOKEN?.trim();
  if (!base || !token) throw new Error("REMOTE_API_BASE 또는 OLIVIA_WORKER_TOKEN이 설정되어 있지 않습니다.");
  const bypass = process.env.VERCEL_BYPASS_SECRET?.trim();
  const response = await fetch(`${base}/api/worker/self-check`, {
    method: "POST", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      "Content-Type": "application/json", Authorization: `Bearer ${token}`,
      "x-olivia-worker": process.env.OLIVIA_WORKER_ID?.trim() || process.env.WORKER_ID?.trim() || "jake-macstudio-01",
      ...(bypass ? { "x-vercel-protection-bypass": bypass } : {}),
    },
    body: JSON.stringify(check),
  });
  if (!response.ok) throw new Error(`점검 결과를 보내지 못했습니다(HTTP ${response.status}).`);
}

export type SelfCheckDeps = { nas: NasDeps; hermes: () => Promise<boolean>; disks: () => Promise<WorkerDiskCheck[]>; send: (check: WorkerSelfCheck) => Promise<void> };
const selfCheckDeps: SelfCheckDeps = {
  nas: nasDeps, hermes: hermesAnswers, send,
  disks: async () => (await Promise.all([
    checkDisk("workstation", process.env.OLIVIA_PHOTO_SOURCE_ROOT || process.env.SOURCE_ROOT),
    checkDisk("agentstation", process.env.OLIVIA_PHOTO_WORK_ROOT),
  ])).flat(),
};

/** 설정값이 아니라 지금 정말 돌아가는지 보고, 결과를 서버에 보낸다. */
export function runSelfCheck(options: { manualReconnect?: boolean } = {}, deps: SelfCheckDeps = selfCheckDeps): Promise<WorkerSelfCheck> {
  return withLock(async () => {
    const previous = await readPrevious();
    const [hermes, disks] = await Promise.all([deps.hermes(), deps.disks()]);
    const snapshot = (nas: WorkerNasCheck): WorkerSelfCheck => ({
      version: 1, checkedAt: new Date(deps.nas.now()).toISOString(), nas, hermes: { ok: hermes }, disks,
    });
    const nas = await checkNas(previous?.nas ?? null, {
      manual: options.manualReconnect,
      // "다시 연결 중"을 보내지 못해도 연결은 시도한다.
      onAttempt: async (state) => { await deps.send(snapshot(state)).catch((error) => { console.warn("[self-check] 연결 중 상태를 보내지 못했습니다.", error); }); },
    }, deps.nas);
    const check = snapshot(nas);
    // 보내지 못해도 끊긴 시각과 실패 횟수는 잃지 않게 먼저 저장한다.
    await writeState("self-check.json", JSON.stringify(check));
    const nextRegular = deps.nas.now() + SELF_CHECK_INTERVAL_MS;
    const due = nas.nextAttemptAt ? Math.min(nextRegular, Date.parse(nas.nextAttemptAt)) : nextRegular;
    await writeState("self-check-due", `${Math.ceil(due / 1_000)}\n`);
    await deps.send(check);
    return check;
  });
}

/** [다시 연결]이 보낸 작업. 지금 한 번만 시도하고 결과와 이유를 돌려준다. */
export async function reconnectNasNow(deps?: SelfCheckDeps): Promise<{ ok: true; connected: boolean; reason: string | null }> {
  const { nas } = await runSelfCheck({ manualReconnect: true }, deps);
  return { ok: true, connected: nas.connected, reason: nas.connected ? null : nas.reason };
}
