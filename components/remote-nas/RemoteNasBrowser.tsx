"use client";

import {
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  File,
  FileImage,
  Folder,
  FolderOpen,
  HardDrive,
  Info,
  LockKeyhole,
  RefreshCw,
  Search,
  Server,
  X,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  buildRemoteNasBreadcrumbs,
  normalizeRemoteNasRelativePath,
  parentRemoteNasPath,
  remoteNasSelectionFromFolder,
  toRemoteNasDisplayPath,
} from "@/lib/remote-nas/path";
import {
  isRemoteFolderUnavailable,
  mockRemoteNasDataSource,
  RemoteNasDataSourceError,
} from "@/lib/remote-nas/remoteNasDataSource";
import type {
  RemoteNasConnectionState,
  RemoteNasDataSource,
  RemoteNasEntry,
  RemoteNasFolderResult,
  RemoteNasSelection,
} from "@/lib/remote-nas/types";
import styles from "./RemoteNasBrowser.module.css";

export type RemoteNasBrowserProps = {
  dataSource?: RemoteNasDataSource;
  initialPath?: string;
  onSelect?: (path: string, selection: RemoteNasSelection) => void;
  onCancel?: () => void;
  foldersOnly?: boolean;
  rootLabel?: string;
  workerLabel?: string;
  folderPickerTitle?: string;
  folderPickerHint?: string;
  onFolderOpened?: (path: string) => void;
  locationControl?: ReactNode;
};

const REMOTE_NAS_DATE_FORMATTER = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});
const REMOTE_NAS_FOLDER_DATE_FORMATTER = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "long",
  day: "numeric",
});
const DOUBLE_TAP_MS = 300;

function formatFileSize(sizeBytes: number | null): string {
  if (sizeBytes === null) return "—";
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 ** 2) return `${Math.round(sizeBytes / 1024)} KB`;
  if (sizeBytes < 1024 ** 3) return `${(sizeBytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(sizeBytes / 1024 ** 3).toFixed(1)} GB`;
}

function formatModifiedAt(modifiedAt: string | null): string {
  if (!modifiedAt) return "—";
  const date = new Date(modifiedAt);
  if (Number.isNaN(date.getTime())) return "—";
  return REMOTE_NAS_DATE_FORMATTER.format(date);
}

function formatFolderModifiedAt(modifiedAt: string | null): string {
  if (!modifiedAt) return "수정일 정보 없음";
  const date = new Date(modifiedAt);
  if (Number.isNaN(date.getTime())) return "수정일 정보 없음";
  return `${REMOTE_NAS_FOLDER_DATE_FORMATTER.format(date)} 수정됨`;
}

function getEntryType(entry: RemoteNasEntry): string {
  if (entry.kind === "directory") return "폴더";
  const extension = entry.displayName.split(".").pop()?.toUpperCase();
  if (extension === "JPG" || extension === "JPEG") return "JPEG 이미지";
  if (extension === "CR2") return "Canon RAW";
  if (extension === "JSON") return "JSON 문서";
  if (extension === "TXT") return "텍스트 문서";
  return extension ? `${extension} 파일` : "파일";
}

function EntryIcon({ entry }: { entry: RemoteNasEntry }) {
  if (entry.kind === "directory") return <Folder size={20} strokeWidth={1.65} aria-hidden="true" />;
  if (entry.mimeType?.startsWith("image/")) return <FileImage size={20} strokeWidth={1.65} aria-hidden="true" />;
  return <File size={20} strokeWidth={1.65} aria-hidden="true" />;
}

export default function RemoteNasBrowser({
  dataSource = mockRemoteNasDataSource,
  initialPath = "",
  onSelect,
  onCancel,
  foldersOnly = false,
  rootLabel,
  workerLabel = "Mac Studio",
  folderPickerTitle,
  folderPickerHint,
  onFolderOpened,
  locationControl,
}: RemoteNasBrowserProps) {
  const explicitSelection = Boolean(folderPickerTitle);
  const [sortByName, setSortByName] = useState(false);
  const [currentPath, setCurrentPath] = useState(() => normalizeRemoteNasRelativePath(initialPath));
  const [result, setResult] = useState<RemoteNasFolderResult | null>(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [errorConnection, setErrorConnection] = useState<RemoteNasConnectionState | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedFolder, setSelectedFolder] = useState<RemoteNasSelection | null>(null);
  const [hintVisible, setHintVisible] = useState(true);
  const [fallbackNotice, setFallbackNotice] = useState("");
  const hasOpenedFolder = useRef(false);
  const lastTapRef = useRef<{ path: string; timestamp: number } | null>(null);
  const deferredQuery = useDeferredValue(query);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    setLoading(true);
    setError("");
    setErrorConnection(null);
    const options = { signal: controller.signal, foldersOnly, includeFolderDates: explicitSelection };
    const request = currentPath ? dataSource.listFolder(currentPath, options) : dataSource.listRoot(options);
    request
      .then((nextResult) => {
        if (!active) return;
        hasOpenedFolder.current = true;
        setResult(nextResult);
        // 폴더를 열거나 상위 경로로 이동했을 때 이전에 골랐던 숨은 하위 폴더를
        // 그대로 적용하지 않는다. 현재 화면의 폴더를 기본 선택으로 맞춘다.
        if (!explicitSelection) setSelectedFolder(remoteNasSelectionFromFolder(nextResult));
        onFolderOpened?.(nextResult.path);
        setErrorConnection(null);
      })
      .catch((cause: unknown) => {
        if (!active || (cause instanceof DOMException && cause.name === "AbortError")) return;
        const reason = cause instanceof Error ? cause.message : "NAS 폴더를 불러오지 못했습니다.";
        // Only the folder remembered from last time is replaced; a folder the user opens still shows its error.
        if (explicitSelection && currentPath && !hasOpenedFolder.current && isRemoteFolderUnavailable(cause)) {
          setFallbackNotice(`지난번 폴더를 열 수 없어 저장소 목록을 열었습니다. ${reason}`);
          setCurrentPath("");
          return;
        }
        setError(reason);
        if (cause instanceof RemoteNasDataSourceError) setErrorConnection(cause.connection);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [currentPath, dataSource, explicitSelection, foldersOnly, onFolderOpened, reloadKey]);

  const breadcrumbs = useMemo(() => buildRemoteNasBreadcrumbs(currentPath), [currentPath]);
  const visibleEntries = useMemo(() => {
    const entries = result?.path === currentPath ? result.entries : [];
    const normalizedQuery = deferredQuery.trim().normalize("NFC").toLocaleLowerCase("ko-KR");
    const matches = normalizedQuery
      ? entries.filter((entry) => entry.displayName.toLocaleLowerCase("ko-KR").includes(normalizedQuery))
      : entries;
    if (!explicitSelection || sortByName) return matches;
    const modified = (entry: RemoteNasEntry) => Date.parse(entry.modifiedAt ?? "") || 0;
    return [...matches].sort((left, right) => modified(right) - modified(left));
  }, [currentPath, deferredQuery, explicitSelection, result, sortByName]);

  const navigateTo = (path: string) => {
    const nextPath = normalizeRemoteNasRelativePath(path);
    setQuery("");
    setFallbackNotice("");
    if (nextPath === currentPath) {
      if (!explicitSelection && result?.path === currentPath) setSelectedFolder(remoteNasSelectionFromFolder(result));
      return;
    }
    setSelectedFolder(null);
    lastTapRef.current = null;
    setCurrentPath(nextPath);
  };

  const handleBack = () => {
    if (currentPath) {
      navigateTo(parentRemoteNasPath(currentPath));
      return;
    }
    onCancel?.();
  };

  const handleSelect = () => {
    if (!selectedFolder || loading || error) return;
    onSelect?.(selectedFolder.path, selectedFolder);
  };

  const stageDirectory = (entry: RemoteNasEntry) => {
    setSelectedFolder({
      path: entry.path,
      displayPath: entry.displayPath,
      rootName: result?.rootName || "Workstation(M.2SSD)",
      ...(entry.workerPath ? { workerPath: entry.workerPath } : {}),
    });
  };

  const handleDirectoryTap = (entry: RemoteNasEntry) => {
    const timestamp = Date.now();
    const previousTap = lastTapRef.current;
    const isDoubleTap = previousTap?.path === entry.path && timestamp - previousTap.timestamp <= DOUBLE_TAP_MS;
    stageDirectory(entry);
    if (isDoubleTap) {
      lastTapRef.current = null;
      navigateTo(entry.path);
      return;
    }
    lastTapRef.current = { path: entry.path, timestamp };
  };

  const totalEntries = result?.path === currentPath ? result.entries.length : 0;
  const visibleFolderCount = visibleEntries.filter((entry) => entry.kind === "directory").length;
  const displaySegments = result?.path === currentPath ? result.displayPath.split("/") : [];
  const displayLocation = explicitSelection
    ? displaySegments.join(" › ") || "저장소"
    : result?.path === currentPath ? result.displayPath : currentPath ? toRemoteNasDisplayPath(currentPath) : rootLabel || "NAS Root";
  const connection = errorConnection ?? result?.connection;
  const selectingCurrentFolder = selectedFolder?.path === currentPath;
  const sourceIsMock = connection?.source === "mock";
  const macStudioState = connection?.macStudio ?? "unknown";
  const nasState = connection?.nas ?? "unknown";
  const unknownLabel = error ? "Unknown" : "Checking";
  const macStudioLabel = macStudioState === "offline" ? "Offline" : macStudioState === "online" ? "Online" : unknownLabel;
  const nasLabel = nasState === "disconnected" ? "Disconnected" : nasState === "connected" ? "Connected" : unknownLabel;

  return (
    <section className={`${styles.browser} ${foldersOnly ? styles.folderPicker : ""} ${explicitSelection ? styles.scopedPicker : ""}`} aria-label={folderPickerTitle || (foldersOnly ? "원격 NAS 폴더 선택기" : "원격 NAS 파일 브라우저")}>
      <header className={styles.header}>
        <button type="button" className={styles.backButton} onClick={handleBack} aria-label={currentPath ? "상위 폴더로 이동" : "원격 파일 브라우저 닫기"}>
          {currentPath ? <ChevronLeft size={21} aria-hidden="true" /> : <X size={19} aria-hidden="true" />}
        </button>

        <div className={styles.identity}>
          <span className={styles.identityIcon}><HardDrive size={22} strokeWidth={1.6} aria-hidden="true" /></span>
          <span>
            <small>OLIVIA REMOTE FILES</small>
            <strong>{folderPickerTitle || rootLabel || "Workstation(M.2SSD)"}</strong>
          </span>
        </div>

        <div className={styles.connectionStates} aria-label="연결 상태">
          {error ? <span className={styles.connectionError} role="alert" title={error}>{error}</span> : <>
            {sourceIsMock ? <span className={styles.previewBadge}>미리보기 데이터</span> : null}
            <span className={styles.statusBadge} aria-label={`${workerLabel} ${macStudioLabel}`}>
              <i className={macStudioState === "unknown" ? styles.unknownDot : macStudioState === "offline" ? styles.offlineDot : styles.onlineDot} />
              <span className={styles.statusLong}>{workerLabel} {macStudioLabel}</span>
              <span className={styles.statusShort} aria-hidden="true">{workerLabel === "MacBook Pro" ? "MBP" : "MAC"}</span>
            </span>
            {locationControl ? null : <span className={styles.statusBadge} aria-label={`NAS ${nasLabel}`}>
              <i className={nasState === "unknown" ? styles.unknownDot : nasState === "disconnected" ? styles.offlineDot : styles.onlineDot} />
              <span className={styles.statusLong}>NAS {nasLabel}</span>
              <span className={styles.statusShort} aria-hidden="true">NAS</span>
            </span>}
          </>}
        </div>
      </header>

      <div className={styles.toolbar}>
        {locationControl}
        <nav className={styles.breadcrumbs} aria-label={explicitSelection ? "현재 저장소 경로" : "현재 NAS 경로"}>
          {breadcrumbs.map((crumb, index) => {
            const label = explicitSelection
              ? crumb.root ? "저장소" : displaySegments[index - 1] || (index === 1 ? "저장소" : crumb.label)
              : crumb.root && rootLabel ? rootLabel : crumb.label;
            return (
              <span key={crumb.path || "root"}>
                {index > 0 ? <ChevronRight size={13} aria-hidden="true" /> : null}
                <button
                  type="button"
                  onClick={() => navigateTo(crumb.path)}
                  aria-current={index === breadcrumbs.length - 1 ? "page" : undefined}
                  title={label}
                >
                  {crumb.root ? <HardDrive size={15} strokeWidth={1.6} aria-hidden="true" /> : null}
                  {label}
                </button>
              </span>
            );
          })}
        </nav>

        <label className={styles.searchBox}>
          <Search size={17} strokeWidth={1.7} aria-hidden="true" />
          <span className={styles.srOnly}>현재 폴더 검색</span>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="현재 폴더 검색" type="search" />
          {query ? <button type="button" onClick={() => setQuery("")} aria-label="검색어 지우기"><X size={15} aria-hidden="true" /></button> : null}
        </label>
      </div>

      {folderPickerHint ? <div className={styles.selectionHint} role="status">
        <Info size={16} aria-hidden="true" /><span>{folderPickerHint}</span>
      </div> : null}
      {fallbackNotice ? <div className={styles.selectionHint} role="status">
        <Info size={16} aria-hidden="true" /><span>{fallbackNotice}</span>
      </div> : null}
      {hintVisible && !explicitSelection ? (
        <div className={styles.selectionHint}>
          <Info size={16} strokeWidth={1.8} aria-hidden="true" />
          <span><strong>한 번 탭:</strong> 폴더 선택 <i>·</i> <strong>두 번 탭:</strong> 폴더 열기</span>
          <button type="button" onClick={() => setHintVisible(false)} aria-label="폴더 선택 안내 닫기"><X size={15} aria-hidden="true" /></button>
        </div>
      ) : null}

      <div className={styles.locationBar}>
        <FolderOpen size={16} strokeWidth={1.7} aria-hidden="true" />
        <strong>{displayLocation}</strong>
        {loading ? <span className={styles.loadingLabel}>불러오는 중…</span> : <span className={styles.locationCount}>{visibleFolderCount}개의 폴더</span>}
        {explicitSelection ? (
          <button type="button" className={styles.sortButton} onClick={() => setSortByName((value) => !value)}>
            {sortByName ? "최근 수정 순" : "이름순"}
          </button>
        ) : null}
      </div>

      <div className={styles.listArea} aria-busy={loading}>
        {loading ? <div className={styles.loadingBar} aria-hidden="true"><i /></div> : null}

        <div className={styles.columnHeader} aria-hidden="true">
          <span>{foldersOnly ? "폴더명" : "이름"}</span>{!foldersOnly ? <><span>종류</span><span>크기</span><span>수정일</span></> : null}
        </div>

        <div className={styles.entries} role="list">
          {error ? (
            <div className={styles.emptyState} role="alert">
              <span><Server size={25} strokeWidth={1.5} aria-hidden="true" /></span>
              <strong>폴더를 불러오지 못했습니다.</strong>
              <p>{error}</p>
              <button type="button" onClick={() => setReloadKey((value) => value + 1)}><RefreshCw size={15} aria-hidden="true" /> 다시 시도</button>
            </div>
          ) : null}

          {!error && !loading && visibleEntries.length === 0 ? (
            <div className={styles.emptyState}>
              <span><FolderOpen size={25} strokeWidth={1.5} aria-hidden="true" /></span>
              <strong>{query ? "검색 결과가 없습니다." : "비어 있는 폴더입니다."}</strong>
              <p>{query ? "파일명이나 폴더명을 다시 확인해주세요." : "이 폴더에는 표시할 항목이 없습니다."}</p>
            </div>
          ) : null}

          {!error ? visibleEntries.map((entry) => {
            const selected = entry.kind === "directory" && selectedFolder?.path === entry.path;
            const content = (
              <>
                <span className={styles.entryName}>
                  <i className={entry.kind === "directory" ? styles.folderIcon : styles.fileIcon}><EntryIcon entry={entry} /></i>
                  <span>
                    <strong>{entry.displayName}</strong>
                    {entry.kind === "directory"
                      ? <small>{formatFolderModifiedAt(entry.modifiedAt)}</small>
                      : !foldersOnly ? <small>{getEntryType(entry)} · {formatFileSize(entry.sizeBytes)} · {formatModifiedAt(entry.modifiedAt)}</small> : null}
                  </span>
                  {entry.kind === "directory" ? selected
                    ? <span className={styles.entryCheck}><Check size={16} strokeWidth={2.3} aria-hidden="true" /></span>
                    : <ChevronRight className={styles.entryChevron} size={16} aria-hidden="true" /> : null}
                </span>
                {!foldersOnly ? <><span className={styles.entryMeta}>{getEntryType(entry)}</span><span className={styles.entryMeta}>{formatFileSize(entry.sizeBytes)}</span><span className={styles.entryMeta}>{formatModifiedAt(entry.modifiedAt)}</span></> : null}
              </>
            );

            if (explicitSelection && entry.kind === "directory") return (
              <div key={entry.path} className={`${styles.pickerRow} ${selected ? styles.pickerRowSelected : ""}`} role="listitem">
                <button type="button" className={styles.entryRow} onClick={() => navigateTo(entry.path)} title={entry.displayPath} aria-label={`${entry.displayName} 열기`}>
                  {content}
                </button>
                <button type="button" className={styles.stageButton} onClick={() => stageDirectory(entry)} aria-label={`${entry.displayName} 선택`} aria-pressed={selected}>
                  {selected ? "선택됨" : "선택"}
                </button>
              </div>
            );

            return entry.kind === "directory" ? (
              <button
                key={entry.path}
                type="button"
                className={`${styles.entryRow} ${selected ? styles.entryRowSelected : ""}`}
                onClick={() => handleDirectoryTap(entry)}
                title={`${entry.displayName} 폴더 선택, 두 번 탭하여 열기`}
                aria-label={`${entry.displayName} 폴더${selected ? ", 선택됨" : ", 한 번 탭하여 선택"}. 두 번 탭하여 열기`}
                role="listitem"
              >
                {content}
              </button>
            ) : (
              <div key={entry.path} className={`${styles.entryRow} ${styles.fileRow}`} title={entry.displayPath} role="listitem">
                {content}
              </div>
            );
          }) : null}
        </div>
      </div>

      <footer className={styles.footer}>
        {explicitSelection ? (
          <div className={styles.selectedName} aria-live="polite">
            선택: {selectedFolder?.displayPath.split("/").at(-1) || "없음"}
          </div>
        ) : <div className={styles.footerMeta}>
          <strong>{query ? `${visibleEntries.length} / ${totalEntries}` : totalEntries}개 {foldersOnly ? "폴더" : "항목"}</strong>
          <span><LockKeyhole size={13} strokeWidth={1.8} aria-hidden="true" /> 읽기 전용</span>
        </div>}
        <div className={styles.footerActions}>
          <button type="button" className={styles.cancelButton} onClick={onCancel}>취소</button>
          <button type="button" className={styles.selectButton} onClick={handleSelect} disabled={!selectedFolder || loading || Boolean(error)}>
            {explicitSelection ? "선택 완료" : <>
              <FolderOpen size={17} strokeWidth={1.8} aria-hidden="true" /> {selectingCurrentFolder ? "현재 폴더 적용" : "선택한 폴더 적용"} ({selectedFolder ? 1 : 0}) <ArrowRight size={17} aria-hidden="true" />
            </>}
          </button>
        </div>
      </footer>
    </section>
  );
}
