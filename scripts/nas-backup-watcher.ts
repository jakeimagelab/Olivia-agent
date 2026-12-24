#!/usr/bin/env node

// Olivia OS 2.0 — PHASE 6 NAS Backup Watcher + Backup Ready Notification.
//
// 왜 완전히 새로운 감지 엔진을 만들지 않았는가: scripts/photo-storage-watcher.ts가 쓰는
// PhotoStorageWatcher(lib/photo-classifier/node/photoWatcher.ts)가 이미 baseline/신규 감지/
// 안정화(stable duration)/SOURCE_OFFLINE 복구/atomic state 저장/중복 실행 방지 lock을 전부
// 검증된 상태로 구현하고 있다. 이 스크립트는 그 엔진을 "다른 report 대상"(photo_storage_projects
// 대신 worker_events/BACKUP_READY)으로 재사용만 한다 — 상태 파일과 워커 이름을 분리해서 기존
// PHASE 3-6 파이프라인(photo:watch)과 서로 간섭하지 않는다.
//
// 이 스크립트는 이 Next.js 저장소의 체크아웃 안에서 실행되는 것을 전제로 한다(기존
// photo-storage-watcher.ts와 동일한 실행 모델). Mac Studio의 /Users/jakemacstudio/OliviaWorker/
// 안에 있는 worker.sh/remote-bridge.sh와는 별개 프로세스이며 서로를 대체하지 않는다.

import { readFileSync, existsSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { PhotoStorageWatcher, type PhotoWatcherCountsReport, type PhotoWatcherHeartbeat, type PhotoWatcherReadyReport } from "@/lib/photo-classifier/node/photoWatcher";
import { startPhotoWatcherWithLockRetry } from "@/lib/photo-classifier/node/watcherStartup";
import { resolveServerBaseUrl } from "@/lib/baseUrl";

loadEnvConfig(process.cwd());

// worker.env(bin/worker.sh 등 기존 Mac Studio 스크립트가 쓰는 파일)를 이 프로세스의 실행
// 방식과 무관하게 추가로 읽는다 — launchd EnvironmentVariables에 다 옮겨적지 않아도 되게
// 하기 위한 최소한의 편의 기능이다. .env.local에 이미 있는 값은 덮어쓰지 않는다(우선순위:
// 이미 설정된 process.env > .env.local > worker.env).
function loadWorkerEnvFile(): void {
  const configuredPath = process.env.OLIVIA_WORKER_ENV_PATH?.trim();
  const candidate = configuredPath || path.join(process.env.HOME || "", "OliviaWorker", "config", "worker.env");
  if (!existsSync(candidate)) return;
  const raw = readFileSync(candidate, "utf8");
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const equalsIndex = trimmed.indexOf("=");
    if (equalsIndex <= 0) continue;
    const key = trimmed.slice(0, equalsIndex).trim();
    if (!key || process.env[key] !== undefined) continue;
    let value = trimmed.slice(equalsIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}
loadWorkerEnvFile();

function optionValue(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function positiveNumber(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${name}은(는) 0보다 큰 숫자여야 합니다.`);
  return parsed;
}

// 코드 요청서(2026-09-18) 작업 D — 두 감지기가 같은 NAS root를 동시에 감시하면 중복 알림/산출물
// 구조 불일치가 재발한다(이 작업 자체의 원인이었던 문제). package.json에서 photo:watch 실행
// 스크립트는 제거했지만, 롤백을 위해 파일 자체는 남겨뒀으므로 누군가 수동으로 다시 실행할 수
// 있다 — 차단하지 않고(요청서: "경고 로그"만 요구) photo-storage-watcher.ts의 기본 lock 파일이
// 있으면 경고만 남긴다. lib/photo-classifier/node/photoWatcher.ts의 defaultStatePath()와
// 동일한 기본 경로 규칙을 그대로 따른다(그 파일은 건드리지 않는다).
function photoStorageWatcherLockPath(): string {
  const configuredState = process.env.OLIVIA_PHOTO_WATCH_STATE_PATH?.trim();
  const statePath = configuredState && path.isAbsolute(configuredState)
    ? path.normalize(configuredState)
    : path.join(process.cwd(), ".olivia", "photo-watcher-state.json");
  return `${statePath}.lock`;
}

async function warnIfPhotoStorageWatcherRunning(): Promise<void> {
  const lockPath = photoStorageWatcherLockPath();
  if (existsSync(lockPath)) {
    console.warn(`[NAS_WATCHER] WARNING photo-storage-watcher(photo:watch)가 동시에 실행 중인 것으로 보입니다(lock=${lockPath}) — 같은 NAS root를 중복 감지해 알림이 두 번 뜰 수 있습니다.`);
  }
}

type BackupReadyEventPayload = {
  workerId: string;
  eventType: "BACKUP_READY";
  source: "NAS";
  sourceRoot: string;
  folderName: string;
  fileCount: number;
  totalBytes: number;
  rawCount: number;
  jpgCount: number;
  jpgBytes: number;
  detectedAt: string;
  readyAt: string;
};

type PhotoCountsPayload = {
  workerId: string;
  eventType: "PHOTO_COUNTS";
  folderName: string;
  rawCount: number;
  jpgCount: number;
  jpgBytes: number;
};

const args = process.argv.slice(2);
const once = args.includes("--once");

function reportFatal(message: string): void {
  const line = `[NAS_WATCHER] ERROR ${message}`;
  // 운영자가 stdout만 보더라도 치명적 오류를 놓치지 않게 두 스트림에 모두 남긴다.
  console.error(line);
  console.log(line);
}

async function writeHeartbeat(target: string, heartbeat: PhotoWatcherHeartbeat): Promise<void> {
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(heartbeat)}\n`, "utf8");
  await rename(temporary, target);
}

async function main(): Promise<void> {
  // §5 "worker.env를 읽어 SOURCE_ROOT... 사용한다" — 기존 사진 파이프라인이 쓰는
  // OLIVIA_PHOTO_SOURCE_ROOT를 그대로 재사용할 수 있으면 재사용하되(같은 볼륨), 사용자가 지정한
  // SOURCE_ROOT 변수명을 우선한다.
  const sourceRoot = process.env.SOURCE_ROOT?.trim() || process.env.OLIVIA_PHOTO_SOURCE_ROOT?.trim();
  if (!sourceRoot) {
    reportFatal("SOURCE_ROOT(또는 OLIVIA_PHOTO_SOURCE_ROOT) 환경변수가 설정되어 있지 않습니다.");
    process.exitCode = 1;
    return;
  }
  // workRoot(SSD2)는 이 watcher의 스캔 로직에서 실제로 쓰이지 않는다(로그 redaction에만
  // 쓰임) — §0 "SSD2 연결 때문에 NAS Watcher가 실패하면 안 된다"를 지키기 위해
  // getStorageRoots()(OLIVIA_PHOTO_WORK_ROOT 필수)를 거치지 않고 여기서 직접 구성한다.
  const workRoot = process.env.OLIVIA_PHOTO_WORK_ROOT?.trim() || sourceRoot;

  const remoteApiBase = (process.env.REMOTE_API_BASE?.trim() || resolveServerBaseUrl()).replace(/\/+$/, "");
  const eventsUrl = `${remoteApiBase}/api/worker/events`;
  const workerToken = process.env.WORKER_TOKEN?.trim() || process.env.OLIVIA_WORKER_TOKEN?.trim();
  if (!workerToken) {
    reportFatal("WORKER_TOKEN(또는 OLIVIA_WORKER_TOKEN)이 설정되어 있지 않습니다.");
    process.exitCode = 1;
    return;
  }
  const workerId = process.env.WORKER_ID?.trim() || process.env.OLIVIA_WORKER_ID?.trim() || "jake-macstudio-01";
  const vercelBypassSecret = process.env.VERCEL_BYPASS_SECRET?.trim();

  const intervalSeconds = positiveNumber(optionValue(args, "--interval-seconds"), "--interval-seconds")
    ?? positiveNumber(process.env.OLIVIA_NAS_WATCH_INTERVAL_SECONDS, "OLIVIA_NAS_WATCH_INTERVAL_SECONDS")
    ?? 30;
  const workerHome = process.env.OLIVIA_WORKER_HOME?.trim() || path.join(process.env.HOME || process.cwd(), "OliviaWorker");
  const heartbeatPath = process.env.OLIVIA_NAS_WATCH_HEARTBEAT_PATH?.trim()
    || path.join(workerHome, "state", "nas-watcher-heartbeat");

  const postEvent = async (payload: BackupReadyEventPayload | PhotoCountsPayload): Promise<void> => {
    const response = await fetch(eventsUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${workerToken}`,
        "x-olivia-worker": workerId,
        ...(vercelBypassSecret ? { "x-vercel-protection-bypass": vercelBypassSecret } : {}),
      },
      body: JSON.stringify(payload),
    });
    // §13 "Application Error 방지" — 이 리포트 실패가 watcher 프로세스를 죽이면 안 된다.
    // 예외를 던지면 PhotoStorageWatcher가 serverSyncStatus를 PENDING으로 유지하고
    // 다음 scan에서 자동 재전송한다(§8 "전송 실패하면 BACKUP_READY 상태 유지").
    if (response.status !== 200 && response.status !== 201) {
      const body = await response.text().catch(() => "");
      throw new Error(`이벤트 전송 실패 (${response.status})${body ? `: ${body.slice(0, 200)}` : ""}`);
    }
  };

  const watcher = new PhotoStorageWatcher({
    roots: { sourceRoot, workRoot },
    // §7 "이미 알려준 폴더를 다시 BACKUP_READY로 알리지 말 것" — 기존 photo:watch와 완전히
    // 분리된 상태 파일을 쓴다. 같은 파일을 공유하면 두 watcher가 서로의 baseline/READY 판정을
    // 덮어써서 §18-6(기존 폴더를 신규 백업으로 오판 금지)을 어길 위험이 생긴다.
    statePath: optionValue(args, "--state-path")
      || process.env.OLIVIA_NAS_WATCH_STATE_PATH?.trim()
      || path.join(process.cwd(), ".olivia", "nas-watcher-state.json"),
    // §5-1/§5-4 기본값: 30초 주기, 90초(30초×3회) 안정화.
    intervalSeconds,
    stableSeconds: positiveNumber(optionValue(args, "--stable-seconds"), "--stable-seconds")
      ?? positiveNumber(process.env.OLIVIA_NAS_STABLE_SECONDS, "OLIVIA_NAS_STABLE_SECONDS")
      ?? 90,
    logger: (message) => console.log(message.replace("[PHOTO_WATCHER]", "[NAS_WATCHER]")),
    reportHeartbeat: async (heartbeat) => writeHeartbeat(heartbeatPath, heartbeat),
    reportReady: async (report: PhotoWatcherReadyReport) => {
      // REVIEW_REQUIRED는 이 watcher가 쓰지 않는 상태다(§5-4에 그런 판정 없음) — 방어적으로
      // READY만 이벤트로 내보낸다.
      if (report.status !== "READY") return;
      const payload: BackupReadyEventPayload = {
        workerId,
        eventType: "BACKUP_READY",
        source: "NAS",
        sourceRoot,
        folderName: report.projectName,
        fileCount: report.fileCount,
        totalBytes: report.totalBytes,
        rawCount: report.rawCount,
        jpgCount: report.jpgCount,
        jpgBytes: report.jpgBytes,
        detectedAt: report.firstSeenAt,
        readyAt: new Date().toISOString(),
      };
      await postEvent(payload);
    },
    // 새 알림 없이 이미 등록된 폴더의 장수만 고친다. 옛 서버는 이 eventType을 거절하므로
    // 서버가 먼저 배포되지 않아도 가짜 백업 알림이 생기지 않는다.
    reportCounts: async ({ projectName, rawCount, jpgCount, jpgBytes }: PhotoWatcherCountsReport) => postEvent({
      workerId, eventType: "PHOTO_COUNTS", folderName: projectName, rawCount, jpgCount, jpgBytes,
    }),
  });

  let shuttingDown = false;
  let dualWatcherTimer: NodeJS.Timeout | undefined;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (dualWatcherTimer) clearInterval(dualWatcherTimer);
    await watcher.stop();
    if (!once) process.exit(0);
  };

  process.once("SIGINT", () => { void shutdown(); });
  process.once("SIGTERM", () => { void shutdown(); });

  try {
    console.log(`[NAS_WATCHER] NAS Watcher started (source=${sourceRoot})`);
    await warnIfPhotoStorageWatcherRunning();
    const result = await startPhotoWatcherWithLockRetry({
      start: () => watcher.start({ once }),
      attempts: 4,
      delayMs: 5_000,
      onRetry: (attempt) => console.log(`[NAS_WATCHER] Photo Watcher lock 충돌 — 5초 후 재시도합니다 (${attempt}/3).`),
    });
    if (once) process.stdout.write(`${JSON.stringify(result)}\n`);
    else {
      // start()가 성공한 뒤에만 보조 타이머를 만든다. 시작 실패 시 이벤트 루프에
      // 타이머가 남아 죽지도 일하지도 않는 좀비 프로세스가 되는 것을 막는다.
      dualWatcherTimer = setInterval(() => { void warnIfPhotoStorageWatcherRunning(); }, intervalSeconds * 1000);
      await new Promise<void>(() => undefined);
    }
  } catch (error) {
    if (dualWatcherTimer) clearInterval(dualWatcherTimer);
    await watcher.stop().catch(() => undefined);
    reportFatal(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    if (!once) process.exit(1);
  }
}

void main();
