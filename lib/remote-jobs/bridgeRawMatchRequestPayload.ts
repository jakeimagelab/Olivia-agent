import { finiteNumber, isRemoteJobUuid, safeLogText, safeWorkerRelativePath } from "./requestValidation";
import { normalizeRemoteNasRelativePath } from "@/lib/remote-nas/path";
import type { BridgeRawSearchPayload } from "@/lib/selectMatch/bridgeRawCopyTypes";

type JsonRecord = Record<string, unknown>;

function normalizeRoot(value: unknown): JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("촬영 폴더 식별 정보가 필요합니다.");
  }
  const source = value as JsonRecord;
  const folderName = safeLogText(source.folderName, "projectRoot.folderName", 255).trim().normalize("NFC");
  if (!folderName || /[/\\\0]/u.test(folderName) || folderName === "." || folderName === "..") {
    throw new Error("촬영 폴더 이름이 올바르지 않습니다.");
  }
  return {
    projectKey: safeLogText(source.projectKey, "projectRoot.projectKey", 1000),
    folderName,
    kind: "raw",
    ...(typeof source.relativePath === "string" && source.relativePath.trim()
      ? { relativePath: safeLogText(source.relativePath, "projectRoot.relativePath", 2000) }
      : {}),
  };
}

function normalizeJpg(value: unknown, index: number, moveJpgs: boolean): JsonRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`selectedJpgs[${index}]가 올바르지 않습니다.`);
  }
  const source = value as JsonRecord;
  const captureTimeMs = source.captureTimeMs === null
    ? null
    : finiteNumber(source.captureTimeMs, `selectedJpgs[${index}].captureTimeMs`, 0, 8_640_000_000_000_000, true);
  if (captureTimeMs === undefined) throw new Error(`selectedJpgs[${index}].captureTimeMs가 필요합니다.`);
  return {
    name: safeLogText(source.name, `selectedJpgs[${index}].name`, 500),
    relativePath: safeWorkerRelativePath(source.relativePath, `selectedJpgs[${index}].relativePath`),
    size: finiteNumber(source.size, `selectedJpgs[${index}].size`, moveJpgs ? 1 : 0, Number.MAX_SAFE_INTEGER, true),
    captureTimeMs,
  };
}

export function normalizeBridgeRawMatchRequestPayload(requested: JsonRecord): JsonRecord {
  if (!Array.isArray(requested.selectedJpgs) || requested.selectedJpgs.length < 1 || requested.selectedJpgs.length > 10_000) {
    throw new Error("PHOTO_BRIDGE_RAW_MATCH에는 1~10000장의 JPG가 필요합니다.");
  }
  if (requested.moveJpgs !== undefined && typeof requested.moveJpgs !== "boolean") {
    throw new Error("moveJpgs는 boolean이어야 합니다.");
  }
  const moveJpgs = requested.moveJpgs !== false;
  const linkedJpgSourcePath = !moveJpgs && typeof requested.linkedJpgSourcePath === "string"
    ? normalizeRemoteNasRelativePath(requested.linkedJpgSourcePath) : undefined;
  const deliveredFolderName = moveJpgs
    ? safeLogText(requested.deliveredFolderName, "deliveredFolderName", 255).trim().normalize("NFC")
    : undefined;
  if (moveJpgs && !/^\d+차보정본$/u.test(deliveredFolderName ?? "")) throw new Error("보정본 폴더 이름이 올바르지 않습니다.");
  return {
    projectRoot: normalizeRoot(requested.projectRoot),
    ...(linkedJpgSourcePath ? { linkedJpgSourcePath } : {}),
    ...(moveJpgs ? {
      currentJpgDirectory: safeWorkerRelativePath(requested.currentJpgDirectory, "currentJpgDirectory"),
      deliveredFolderName,
    } : {}),
    selectedJpgs: requested.selectedJpgs.map((jpg, index) => normalizeJpg(jpg, index, moveJpgs)),
    moveJpgs,
    ...(typeof requested.openOutput === "boolean" ? { openOutput: requested.openOutput } : {}),
  };
}

export function normalizeBridgeRawCopyRequestPayload(requested: JsonRecord): JsonRecord {
  if (requested.sourceKind !== "nas" && requested.sourceKind !== "local") throw new Error("사진을 읽는 위치가 올바르지 않습니다.");
  if (!Array.isArray(requested.selectedJpgs) || requested.selectedJpgs.length < 1 || requested.selectedJpgs.length > 10_000) {
    throw new Error("RAW 매칭에는 1~10000장의 JPG가 필요합니다.");
  }
  const jpgRoot = normalizeRoot(requested.jpgRoot);
  if (jpgRoot.relativePath) jpgRoot.relativePath = safeWorkerRelativePath(jpgRoot.relativePath, "JPG 폴더 경로");
  if (requested.sourceKind === "nas" && !jpgRoot.relativePath) throw new Error("선택한 NAS 폴더 경로가 없습니다.");
  return {
    sourceKind: requested.sourceKind,
    jpgRoot,
    selectedJpgs: requested.selectedJpgs.map((jpg, index) => normalizeJpg(jpg, index, true)),
  };
}

function normalizeExplicitBridgeRawSearch(requested: JsonRecord): BridgeRawSearchPayload {
  const { sourceKind, files } = requested;
  if (sourceKind !== "nas" && sourceKind !== "local") throw new Error("RAW 폴더의 워커를 확인해 주세요.");
  const search = requested.rawSearch as { path?: unknown; includeSubfolders?: unknown } | null;
  const directory = safeLogText(search?.path, "RAW 찾을 폴더", 8_000);
  if (!directory.startsWith("/") || directory.slice(1).split("/").some((part) => !part || part === "." || part === "..")
    || directory.includes("\\")) {
    throw new Error("워커 목록에서 RAW 찾을 폴더를 선택해 주세요.");
  }
  if (typeof search?.includeSubfolders !== "boolean") throw new Error("하위 폴더 포함 여부를 확인해 주세요.");
  if (!Array.isArray(files) || files.length < 1 || files.length > 10_000) {
    throw new Error("RAW 매칭에 사용할 파일명은 1~10,000개여야 합니다.");
  }
  const jpgFolder = requested.jpgFolder === undefined ? undefined
    : normalizeRemoteNasRelativePath(safeLogText(requested.jpgFolder, "참고 JPG 폴더", 8_000));
  return {
    sourceKind, rawSearch: { path: directory, includeSubfolders: search.includeSubfolders },
    ...(jpgFolder ? { jpgFolder } : {}),
    files: files.map((entry: unknown) => {
      if (!entry || typeof entry !== "object") throw new Error("RAW 매칭 파일명을 확인해 주세요.");
      const file = entry as JsonRecord;
      const name = safeLogText(file.name, "파일명", 500).trim();
      if (!name || name === "." || name === ".." || /[/\\]/u.test(name)) {
        throw new Error("RAW 매칭 파일명에는 경로를 포함할 수 없습니다.");
      }
      const captureTimeMs = finiteNumber(file.captureTimeMs, "촬영시각", 0, 8_640_000_000_000_000, true);
      return {
        name,
        ...(file.relativePath !== undefined ? { relativePath: safeWorkerRelativePath(file.relativePath, "참고 JPG 경로") } : {}),
        ...(captureTimeMs !== undefined ? { captureTimeMs } : {}),
      };
    }),
  };
}

export function normalizeCheckedBridgeRawCopyRequestPayload(requested: JsonRecord): JsonRecord {
  if (requested.mode === "open") {
    if (!isRemoteJobUuid(requested.copyJobId)) throw new Error("완료된 RAW 작업을 지정해 주세요.");
    if (requested.sourceKind !== "nas" && requested.sourceKind !== "local") throw new Error("사진을 읽는 위치가 올바르지 않습니다.");
    return { mode: "open", copyJobId: requested.copyJobId, sourceKind: requested.sourceKind };
  }
  if (requested.mode !== "preview" && requested.mode !== "copy" && requested.mode !== "move") {
    throw new Error("RAW 매칭 작업 종류가 올바르지 않습니다.");
  }
  const outputFolder = safeWorkerRelativePath(safeLogText(requested.outputFolder, "RAW 결과 폴더", 1_000).trim(), "RAW 결과 폴더");
  if (requested.rawSearch !== undefined && outputFolder.includes("/")) throw new Error("RAW 결과 폴더는 이름만 입력해 주세요.");
  const scope = requested.rawSearch !== undefined
    ? normalizeExplicitBridgeRawSearch(requested) : normalizeBridgeRawCopyRequestPayload(requested);
  const payload = { ...scope, mode: requested.mode, outputFolder };
  if (requested.mode === "preview") return payload;
  if (typeof requested.previewKey !== "string" || !/^[a-f0-9]{64}$/u.test(requested.previewKey)) {
    throw new Error("RAW 매칭을 미리 확인해 주세요.");
  }
  return { ...payload, previewKey: requested.previewKey };
}
