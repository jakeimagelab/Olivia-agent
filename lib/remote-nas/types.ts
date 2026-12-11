export const REMOTE_NAS_ROOT_NAME = "Workstation(M.2SSD)";

export type RemoteNasEntryKind = "directory" | "file";

export type RemoteNasEntry = {
  kind: RemoteNasEntryKind;
  /** Mac Studio가 반환한 원본 이름. Worker 요청에 다시 사용할 때 정규화하지 않는다. */
  name: string;
  /** NAS root 기준 원본 상대 경로. */
  path: string;
  /** 화면 표시 전용 NFC 이름. */
  displayName: string;
  /** 화면 표시 전용 NFC 상대 경로. */
  displayPath: string;
  sizeBytes: number | null;
  modifiedAt: string | null;
  mimeType?: string | null;
  workerPath?: string;
};

export type RemoteNasConnectionState = {
  macStudio: "online" | "offline" | "unknown";
  nas: "connected" | "disconnected" | "unknown";
  source: "mock" | "worker";
};

export type RemoteNasFolderResult = {
  /** 데이터 소스별 루트 이름. 기존 NAS는 Workstation(M.2SSD), 개인별 셀렉은 전용 루트 목록이다. */
  rootName: string;
  path: string;
  displayPath: string;
  entries: RemoteNasEntry[];
  workerPath?: string;
  connection: RemoteNasConnectionState;
  readOnly: true;
};

export type ListRemoteNasFolderOptions = {
  signal?: AbortSignal;
  /** Folder-picker mode: Worker should skip file metadata and return directories only. */
  foldersOnly?: boolean;
  includeFolderDates?: boolean;
};

/** UI가 의존하는 유일한 조회 계약. 후속 LIST_FOLDER adapter가 이 인터페이스를 구현한다. */
export interface RemoteNasDataSource {
  /** Explicit Workstation root lookup. Worker resolves this from SOURCE_ROOT. */
  listRoot(options?: ListRemoteNasFolderOptions): Promise<RemoteNasFolderResult>;
  listFolder(
    relativePath: string,
    options?: ListRemoteNasFolderOptions,
  ): Promise<RemoteNasFolderResult>;
}

export type RemoteNasSelection = {
  /** Worker에 전달할 원본 상대 경로. Root selection is represented as an empty path in UI state only. */
  path: string;
  /** 사용자에게 보여줄 NFC 경로. */
  displayPath: string;
  rootName: string;
  workerPath?: string;
};
