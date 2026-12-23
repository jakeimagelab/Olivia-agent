"use client";

import { Copy, FolderOpen, FolderPlus, FolderSearch, HardDrive, MoveRight, Search } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { ConfirmDialog } from "@/components/workspace-shell/Feedback";
import { usePhotoFolderPicker } from "@/lib/photo/useFolderPicker";
import {
  assertLocalFileMatchOutput,
  ensureLocalFolderPermission,
  executeLocalFileMatch,
  LOCAL_FILE_MATCH_MIN_RATING,
  LOCAL_FILE_MATCH_OUTPUT_NAME,
  openLocalMatchOutputFolder,
  verifyLocalFileMatch,
  type LocalFileMatchAction,
  type LocalFileMatchPlan,
  type LocalFileMatchProgress,
  type LocalFileMatchResult,
  type LocalFileMatchSelectionMode,
} from "@/lib/selectMatch/localFileMatch";
import { usePhotoStudioExecution } from "./PhotoStudioExecutionContext";
import workspaceStyles from "./PhotoWorkspace.module.css";
import styles from "./LocalFileMatchWorkspace.module.css";

type InputFolder = "jpg" | "raw";
type DroppedItem = DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };
type PermissionMethods = { requestPermission?: unknown; queryPermission?: unknown };

const rowsPerPage = 40;
const statusLabel: Record<LocalFileMatchPlan["rows"][number]["status"], string> = {
  matched: "일치",
  missing: "미발견",
  duplicate: "중복",
  conflict: "기존 파일 충돌",
  existing: "동일 파일 있음",
};
const number = new Intl.NumberFormat("ko-KR");
const volume = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 });

function byteLabel(bytes: number) {
  if (bytes >= 1024 ** 3) return `${volume.format(bytes / 1024 ** 3)} GB`;
  if (bytes >= 1024 ** 2) return `${volume.format(bytes / 1024 ** 2)} MB`;
  if (bytes >= 1024) return `${volume.format(bytes / 1024)} KB`;
  return `${number.format(bytes)} B`;
}

function FolderDropCard({ input, folder, canDrop, busy, onPick, onDrop }: {
  input: InputFolder;
  folder?: FileSystemDirectoryHandle;
  canDrop: boolean;
  busy: boolean;
  onPick: () => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const isJpg = input === "jpg";
  const title = isJpg ? "셀렉 완료 폴더" : "RAW 검색 폴더";
  return (
    <section
      className={styles.folder}
      data-dragging={dragging && !busy}
      onDragOver={canDrop ? (event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = busy ? "none" : "copy";
        setDragging(!busy);
      } : undefined}
      onDragLeave={() => setDragging(false)}
      onDrop={canDrop ? (event) => {
        setDragging(false);
        onDrop(event);
      } : undefined}
    >
      <h3><span className={styles.step} aria-hidden="true">{isJpg ? "1" : "2"}</span>{title}</h3>
      <p className={styles.folderName} title={folder?.name}>
        {isJpg ? <FolderOpen size={19} aria-hidden="true" /> : <HardDrive size={19} aria-hidden="true" />}
        <span>{folder?.name ?? (canDrop ? `${isJpg ? "JPG" : "RAW"} 폴더를 여기에 드래그` : `${isJpg ? "JPG" : "RAW"} 폴더를 선택하세요`)}</span>
      </p>
      <button className={styles.button} type="button" disabled={busy} onClick={onPick} aria-label={`${title} 직접 선택`}>
        {folder ? "폴더 변경" : "폴더 직접 선택"}
      </button>
    </section>
  );
}

function ResultTable({ rows, filtered }: { rows: LocalFileMatchPlan["rows"]; filtered: boolean }) {
  const [page, setPage] = useState(0);
  if (!rows.length) return <p className={styles.help}>{filtered
    ? "별점 기준에 맞는 JPG가 없습니다."
    : "셀렉 완료 폴더에 JPG 또는 JPEG 파일이 없습니다."}</p>;
  const pages = Math.ceil(rows.length / rowsPerPage);
  const first = page * rowsPerPage;
  return (
    <>
      <div className={styles.tableScroll}>
        <table className={styles.table} aria-label="매칭 결과">
          <thead><tr><th scope="col">JPG 파일명</th><th scope="col">RAW 파일명</th><th scope="col">상태</th></tr></thead>
          <tbody>
            {rows.slice(first, first + rowsPerPage).map(({ jpgPath, rawPaths, status }) => (
              <tr key={jpgPath}>
                <td title={jpgPath}>{jpgPath.split("/").at(-1)}</td>
                <td>{rawPaths.length === 0 ? "—" : rawPaths.slice(0, 3).map((path) => (
                  <div key={path} title={path}>
                    {path.split("/").at(-1)}
                    {path.includes("/") ? <small>{path.slice(0, path.lastIndexOf("/"))}</small> : null}
                  </div>
                ))}{rawPaths.length > 3 ? <small>외 {number.format(rawPaths.length - 3)}개</small> : null}</td>
                <td data-status={status}>{statusLabel[status]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages > 1 ? (
        <div className={styles.pagination}>
          <button type="button" className={styles.button} disabled={page === 0} onClick={() => setPage(page - 1)}>이전</button>
          <span>{number.format(page + 1)} / {number.format(pages)}</span>
          <button type="button" className={styles.button} disabled={page === pages - 1} onClick={() => setPage(page + 1)}>다음</button>
        </div>
      ) : null}
    </>
  );
}

export default function LocalFileMatchWorkspace({ embedded = false }: { embedded?: boolean }) {
  const picker = usePhotoFolderPicker();
  const { workerPresence } = usePhotoStudioExecution();
  const [jpgFolder, setJpgFolder] = useState<FileSystemDirectoryHandle>();
  const [rawFolder, setRawFolder] = useState<FileSystemDirectoryHandle>();
  const [selectionMode, setSelectionMode] = useState<Exclude<LocalFileMatchSelectionMode, "auto">>("rated");
  const [outputFolder, setOutputFolder] = useState<FileSystemDirectoryHandle | null>(null);
  const [newFolderName, setNewFolderName] = useState(LOCAL_FILE_MATCH_OUTPUT_NAME);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [confirmMove, setConfirmMove] = useState(false);
  const [plan, setPlan] = useState<LocalFileMatchPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [progress, setProgress] = useState<LocalFileMatchProgress | null>(null);
  const [result, setResult] = useState<LocalFileMatchResult | null>(null);
  const [error, setError] = useState("");
  const task = useRef<AbortController | null>(null);

  useEffect(() => () => task.current?.abort(), []);

  const permissions = globalThis.FileSystemDirectoryHandle?.prototype as PermissionMethods | undefined;
  const supported = picker.supported && window.isSecureContext
    && typeof permissions?.requestPermission === "function"
    && typeof permissions?.queryPermission === "function";
  const canDrop = typeof DataTransferItem !== "undefined"
    && typeof (DataTransferItem.prototype as DroppedItem).getAsFileSystemHandle === "function";
  const canMove = supported && workerPresence.online === true;
  const ready = Boolean(workerPresence.online === true && plan?.folders.outputFolder && plan.files.length && !result);
  const transferCount = plan?.transferCount ?? 0;

  async function run(work: (signal: AbortSignal) => Promise<void>) {
    if (task.current) return;
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    setError("");
    try {
      await work(controller.signal);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "파일 작업 중 오류가 발생했습니다.");
    } finally {
      task.current = null;
      if (!controller.signal.aborted) {
        setVerifying(false);
        setBusy(false);
        setProgress(null);
      }
    }
  }

  function selectInput(input: InputFolder, folder: FileSystemDirectoryHandle) {
    if (input === "jpg") setJpgFolder(folder);
    else setRawFolder(folder);
    setPlan(null);
    setResult(null);
  }

  function pickInput(input: InputFolder) {
    void run(async (signal) => {
      const folder = await picker.pick("read");
      if (folder && !signal.aborted) selectInput(input, folder);
    });
  }

  function dropInput(input: InputFolder, event: DragEvent<HTMLElement>) {
    event.preventDefault();
    const items = Array.from(event.dataTransfer.items).filter((item) => item.kind === "file") as DroppedItem[];
    const [item] = items;
    void run(async (signal) => {
      if (items.length !== 1 || !item.getAsFileSystemHandle) throw new Error("폴더 한 개를 놓아 주세요.");
      const handle = await item.getAsFileSystemHandle();
      if (handle?.kind !== "directory") throw new Error("JPG 또는 RAW 파일이 들어 있는 폴더를 놓아 주세요.");
      if (!signal.aborted) selectInput(input, handle as FileSystemDirectoryHandle);
    });
  }

  async function verify(destination: FileSystemDirectoryHandle | null, signal: AbortSignal, prompt: boolean) {
    if (!jpgFolder || !rawFolder) return;
    setVerifying(true);
    setPlan(null);
    setResult(null);
    await Promise.all([
      ensureLocalFolderPermission(jpgFolder, "read", prompt),
      ensureLocalFolderPermission(rawFolder, "read", prompt),
    ]);
    const next = await verifyLocalFileMatch({ jpgFolder, rawFolder, outputFolder: destination }, signal, selectionMode);
    if (!signal.aborted) setPlan(next);
  }

  function pickOutput(create: boolean) {
    void run(async (signal) => {
      const selected = await picker.pick(create ? "readwrite" : "read", { startIn: outputFolder ?? rawFolder });
      if (!selected || signal.aborted) return;
      const folder = create ? await openLocalMatchOutputFolder(selected, newFolderName.trim()) : selected;
      if (jpgFolder && rawFolder) await assertLocalFileMatchOutput({ jpgFolder, rawFolder, outputFolder: folder });
      if (signal.aborted) return;
      setOutputFolder(folder);
      setCreatingFolder(false);
      if (plan) await verify(folder, signal, false);
    });
  }

  function execute(action: LocalFileMatchAction) {
    setConfirmMove(false);
    if (!plan || !ready || (action === "move" && (!canMove || !transferCount))) return;
    void run(async (signal) => {
      const next = await executeLocalFileMatch(plan, action, signal, setProgress, workerPresence.online);
      if (!signal.aborted) setResult(next);
    });
  }

  return (
    <div className={workspaceStyles.workspaceToolSurface} onKeyDown={embedded ? (event) => {
      if (event.key === "Escape") {
        if (!confirmMove) return;
        setConfirmMove(false);
      }
      event.stopPropagation();
    } : undefined}>
      {embedded ? null : (
        <header className={workspaceStyles.workspaceToolHeader}>
          <span className={workspaceStyles.workspaceToolHeaderIcon}><FolderSearch size={18} aria-hidden="true" /></span>
          <span><strong>로컬 파일 매칭</strong><small lang="en">Local File Match</small></span>
        </header>
      )}
      {!supported ? (
        <p className={styles.unsupported}>폴더에 직접 접근하려면 Mac의 Chrome 또는 Edge에서 HTTPS 주소로 열어 주세요.</p>
      ) : (
        <div className={styles.content}>
          <div className={styles.folders}>
            <FolderDropCard input="jpg" folder={jpgFolder} canDrop={canDrop} busy={busy} onPick={() => pickInput("jpg")} onDrop={(event) => dropInput("jpg", event)} />
            <FolderDropCard input="raw" folder={rawFolder} canDrop={canDrop} busy={busy} onPick={() => pickInput("raw")} onDrop={(event) => dropInput("raw", event)} />
          </div>
          <div className={styles.verify}>
            <div className={styles.actions} role="group" aria-label="매칭 대상">
              {([["rated", "Adobe 별점 파일"], ["folder", "폴더 전체 JPG"]] as const).map(([mode, name]) => (
                <button key={mode} type="button" className={styles.button} aria-pressed={selectionMode === mode} disabled={busy}
                  onClick={() => { setSelectionMode(mode); setPlan(null); setResult(null); }}>
                  {name}
                </button>
              ))}
            </div>
            <button type="button" className={styles.button} data-primary={!ready} disabled={busy || !jpgFolder || !rawFolder} onClick={() => void run((signal) => verify(outputFolder, signal, true))}>
              <Search size={16} aria-hidden="true" /> 검증 및 찾기
            </button>
            {!jpgFolder || !rawFolder ? <p className={styles.help}>폴더 두 개를 지정하면 파일명으로 매칭합니다.</p> : null}
            {verifying ? <p className={styles.help} role="status">하위 폴더와 파일을 확인하고 있습니다.</p> : null}
          </div>

          {plan ? (
            <section className={styles.results} aria-label="매칭 검증">
              <dl className={styles.counts}>
                <div><dt>셀렉 JPG</dt><dd>{number.format(plan.rows.length)}</dd></div>
                <div><dt>매칭 RAW</dt><dd>{number.format(plan.files.length)}</dd></div>
                <div><dt>미발견</dt><dd>{number.format(plan.counts.missing)}</dd></div>
                <div><dt>중복</dt><dd>{number.format(plan.counts.duplicate)}</dd></div>
                <div><dt>기존 파일 충돌</dt><dd>{number.format(plan.counts.conflict)}</dd></div>
                <div><dt>예상 용량</dt><dd>{byteLabel(plan.expectedBytes)}</dd></div>
              </dl>
              {plan.jpgCount > 0 ? <p className={styles.help}>{plan.selectionMode === "rated"
                ? `Adobe 별점 ${LOCAL_FILE_MATCH_MIN_RATING}개 이상 · JPG ${number.format(plan.rows.length)} / ${number.format(plan.jpgCount)}장`
                : `폴더의 JPG 전체 ${number.format(plan.jpgCount)}장`}</p> : null}
              <ResultTable rows={plan.rows} filtered={plan.selectionMode === "rated"} />
            </section>
          ) : null}

          <section className={styles.output} aria-label="결과 폴더">
            <div className={styles.outputTop}>
              <div><h3>결과 폴더</h3><p className={styles.help}>{outputFolder?.name ?? "RAW를 저장할 폴더를 지정하세요."}</p></div>
              <div className={styles.actions}>
                <button className={styles.button} type="button" disabled={busy} onClick={() => pickOutput(false)}>{outputFolder ? "결과 폴더 변경" : "결과 폴더 선택"}</button>
                <button className={styles.button} type="button" disabled={busy} aria-expanded={creatingFolder} onClick={() => setCreatingFolder(!creatingFolder)}>
                  <FolderPlus size={16} aria-hidden="true" /> 새 폴더 만들기
                </button>
              </div>
            </div>
            {creatingFolder ? (
              <form className={styles.createForm} onSubmit={(event: FormEvent<HTMLFormElement>) => { event.preventDefault(); pickOutput(true); }}>
                <label>새 폴더 이름 <input value={newFolderName} disabled={busy} onChange={(event) => setNewFolderName(event.target.value)} required /></label>
                <button className={styles.button} disabled={busy || !newFolderName.trim()} type="submit">위치 선택하고 만들기</button>
              </form>
            ) : null}
          </section>

          {error || picker.error ? <p className={styles.error} role="alert">{error || picker.error}</p> : null}
          {progress ? (
            <section className={styles.results} aria-label="파일 작업 진행">
              <div className={styles.progressText} role="status">
                <strong>{progress.currentFile}</strong>
                <span>처리 {number.format(progress.processed)} / {number.format(progress.total)} · 완료 {number.format(progress.completed)} · 오류 {number.format(progress.errors)} · 중복 {number.format(plan?.counts.duplicate ?? 0)} · {Math.round(100 * progress.processed / Math.max(1, progress.total))}%</span>
              </div>
              <progress value={progress.processed} max={Math.max(1, progress.total)} aria-label="파일 작업 진행률" />
            </section>
          ) : null}
          {result && plan ? (
            <section className={styles.results} aria-label="파일 작업 결과">
              <h3 role="status">RAW 매칭 및 {result.action === "copy" ? "복사" : "이동"} {result.failures.length ? "결과" : "완료"}</h3>
              <p className={styles.help}>셀렉 JPG {number.format(plan.rows.length)}장 · 매칭 RAW {number.format(plan.files.length)}장 · {result.action === "copy" ? "복사" : "이동"} 완료 {number.format(result.completed)}장 · 동일 파일 {number.format(result.skipped)}장 · 미발견 {number.format(plan.counts.missing)}장 · 중복 {number.format(plan.counts.duplicate)}장 · 기존 파일 충돌 {number.format(plan.counts.conflict)}장 · 오류 {number.format(result.failures.length)}장</p>
              {result.failures.length ? (
                <ul className={styles.failures}>
                  {result.failures.map(({ path, message }) => <li key={path}>{path} · {message}</li>)}
                </ul>
              ) : null}
            </section>
          ) : null}

          <div className={styles.actionBar}>
            <div>
              {!plan ? <p className={styles.help}>검증 결과를 확인하면 파일을 처리할 수 있습니다.</p> : null}
              {plan && !plan.files.length ? <p className={styles.help}>처리할 수 있는 RAW가 없습니다.</p> : null}
              <p className={styles.help}>Mac Studio Worker가 RAW를 복사하고 파일 속성을 확인합니다. 결과 폴더는 RAW 검색 폴더 내부에서 선택해 주세요.</p>
              {workerPresence.online !== true ? <p className={styles.help}>Mac Studio Worker 연결이 필요합니다.</p> : null}
            </div>
            <div className={styles.actions}>
              <button type="button" className={styles.button} data-primary={ready} disabled={busy || !ready} onClick={() => execute("copy")}><Copy size={15} aria-hidden="true" /> 복사</button>
              {canMove ? (
                <button type="button" className={styles.button} disabled={busy || !ready || !transferCount} onClick={() => setConfirmMove(true)}><MoveRight size={16} aria-hidden="true" /> 이동</button>
              ) : null}
            </div>
          </div>
        </div>
      )}
      {confirmMove ? (
        <ConfirmDialog
          title={`RAW ${number.format(transferCount)}장을 이동할까요?`}
          description={`${outputFolder?.name}에 저장된 파일의 내용을 확인한 후 원본 위치에서 파일을 제거합니다. Mac Studio가 파일 속성을 보존하고 검증합니다.`}
          confirmLabel="이동"
          onConfirm={() => execute("move")}
          onCancel={() => setConfirmMove(false)}
        />
      ) : null}
    </div>
  );
}
