import type { SelfCheckReport } from "./selfCheckReport";

export type SystemStatusGroup = "cloud" | "mac_studio" | "database";

export type SystemStatusLevel = "ok" | "warning" | "error" | "unknown";

export type SystemStatusItem = {
  id: string;
  group: SystemStatusGroup;
  label: string;
  level: SystemStatusLevel;
  state: string;
  detail?: string;
  remedy?: string;
  toolCount?: number;
  migration?: string;
};

export type SystemStatusReport = {
  ok: true;
  checkedAt: string;
  issueCount: number;
  summary: string;
  items: SystemStatusItem[];
  /** 맥스튜디오 자가 점검. PC·모바일·채팅이 같은 값을 쓴다. */
  selfCheck?: SelfCheckReport;
};

export type WorkerDiagnosticSnapshot = {
  workstationMounted: boolean | null;
  workstationAccessible: boolean | null;
  agentstationMounted: boolean | null;
  agentstationAccessible: boolean | null;
  watcherLastScanAt: string | null;
  watcherProgress: WorkerWatcherProgress | null;
  openAiApiKeyConfigured: boolean | null;
  workerRevision: string | null;
  workerInstalledAt: string | null;
  workerProcessHealth: Record<string, unknown> | null;
};

export type WorkerWatcherProgress = {
  version: 1;
  scannedAt: string;
  sourceStatus: "ONLINE" | "SOURCE_OFFLINE";
  stabilizing: Array<{
    projectName: string;
    elapsedSeconds: number;
    targetSeconds: number;
  }>;
};
