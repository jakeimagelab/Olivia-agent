import type { RemoteBridgeRawMatchJpg } from "@/lib/selectMatch/remoteBridgeRawMatchTypes";
import type { RemoteRawMatchRootLocator } from "@/lib/selectMatch/remoteRawMatchTypes";

export const BRIDGE_RAW_COPY_ACTION = "PHOTO_BRIDGE_RAW_COPY";

export type BridgeRawCopyPayload = {
  sourceKind: "local" | "nas";
  jpgRoot: RemoteRawMatchRootLocator;
  selectedJpgs: RemoteBridgeRawMatchJpg[];
};

export type BridgeRawCopyIssue = {
  kind: "missing" | "duplicate" | "error";
  fileName: string;
  relativePath: string;
  detail: string;
};

export type BridgeRawCopyResult = {
  ok: true;
  selected: number;
  copied: number;
  alreadyCopied: number;
  missing: number;
  duplicates: number;
  failed: number;
  outputDir: string | null;
  issues: BridgeRawCopyIssue[];
};
