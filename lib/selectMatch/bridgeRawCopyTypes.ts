import type { RemoteBridgeRawMatchJpg } from "@/lib/selectMatch/remoteBridgeRawMatchTypes";
import type { RemoteRawMatchRootLocator } from "@/lib/selectMatch/remoteRawMatchTypes";

export const BRIDGE_RAW_COPY_ACTION = "PHOTO_BRIDGE_RAW_COPY";
export const BRIDGE_RAW_CHECKED_ACTION = "PHOTO_BRIDGE_RAW_CHECKED";
export const BRIDGE_RAW_OUTPUT_FOLDER = "Selected_RAW";

export type BridgeRawCopyPayload = {
  sourceKind: "local" | "nas";
  jpgRoot: RemoteRawMatchRootLocator;
  selectedJpgs: RemoteBridgeRawMatchJpg[];
};

export type CheckedBridgeRawOptions = { outputFolder: string } & (
  { mode: "preview" } | { mode: "copy" | "move"; previewKey: string }
);

export type CheckedBridgeRawCopyPayload = BridgeRawCopyPayload & CheckedBridgeRawOptions;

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
  moved?: number;
  alreadyCopied: number;
  missing: number;
  duplicates: number;
  failed: number;
  outputDir: string | null;
  issues: BridgeRawCopyIssue[];
  preview?: { found: number; movable?: number; key: string; parentFolders?: string[]; shootFolders?: string[] };
};
