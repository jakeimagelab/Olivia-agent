"use client";

import { useBridgeChatAutostart } from "./useBridgeChatAutostart";
import { reportBridgeChatJob } from "@/lib/photo-bridge/chatPhotoJob";
import type { BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, FolderOpen, Loader2, OctagonMinus, Scaling, Square } from "lucide-react";
import {
  countSourcePhotos,
  listResultPhotos,
  resultFolderName,
  runPhotoResize,
  type PhotoResizeStats,
} from "@/lib/photoResize/resizePhotos";
import styles from "./PhotoWorkspace.module.css";
import surfaceStyles from "./WorkspaceSurface.module.css";
import { usePhotoStudioExecution } from "./PhotoStudioExecutionContext";
import { usePhotoToolProgress } from "./usePhotoToolProgress";
import { usePhotoFolderPicker } from "@/lib/photo/useFolderPicker";
import { resolveBridgeLocalJpgs } from "@/lib/photo-bridge/standaloneLocalFiles";
import { PhotoToolButton } from "./PhotoToolTheme";
import { usePhotoToolRunCommand } from "./usePhotoToolRunCommand";

type Phase = "idle" | "counting" | "running" | "stopping" | "completed";
const PREVIEW_LIMIT = 24;

const RESOLUTIONS = [2000, 3000, 4000, 4500] as const;
const QUALITIES = [80, 90, 95, 100] as const;
const EMPTY_STATS: PhotoResizeStats = { completed: 0, skipped: 0, failed: 0, failures: [] };

function ChipRow({ label, hint, value, options, custom, onSelect, onCustom }: {
  label: string;
  hint?: string;
  value: number;
  options: readonly number[];
  custom?: boolean;
  onSelect: (value: number) => void;
  onCustom?: (value: number) => void;
}) {
  const isCustomActive = custom && !options.includes(value as (typeof options)[number]);
  return (
    <div style={{ marginBottom: 20 }}>
      <div style={{ fontSize: 11.5, color: "var(--tool-muted)", marginBottom: 9 }}>
        {label} {hint ? <em style={{ fontStyle: "normal", color: "var(--tool-muted)", marginLeft: 6 }}>{hint}</em> : null}
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {options.map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => onSelect(option)}
            style={{
              padding: "9px 16px", borderRadius: 9, fontSize: 13, cursor: "pointer",
              border: `1px solid ${value === option ? "var(--tool-accent)" : "var(--tool-line)"}`,
              background: value === option ? "var(--tool-accent)" : "var(--tool-card)",
              color: value === option ? "var(--tool-on-accent)" : "var(--tool-text)",
              fontWeight: value === option ? 600 : 500,
            }}
          >
            {option}{label.startsWith("해상도") ? "px" : "%"}
          </button>
        ))}
        {onCustom ? (
          <label style={{
            display: "flex", alignItems: "center", gap: 6, padding: "9px 14px", borderRadius: 9, fontSize: 13,
            border: `1px solid ${isCustomActive ? "var(--tool-accent)" : "var(--tool-line)"}`,
            background: isCustomActive ? "var(--tool-accent)" : "var(--tool-card)",
            color: isCustomActive ? "var(--tool-on-accent)" : "var(--tool-text)",
            whiteSpace: "nowrap",
          }}>
            직접 입력
            <input
              type="number" min={500} max={10000} placeholder="0000"
              onFocus={() => onCustom(value)}
              onChange={(event) => { const n = Number(event.target.value); if (n > 0) onCustom(n); }}
              style={{ width: 74, minWidth: 74, background: "transparent", border: "none", color: "inherit", font: "inherit", fontSize: 13, outline: "none" }}
            />
          </label>
        ) : null}
      </div>
    </div>
  );
}

function StatBox({ label, value, tone }: { label: string; value: number; tone: "ok" | "skip" | "fail" }) {
  const color = tone === "ok" ? "var(--tool-text)" : tone === "skip" ? "var(--tool-run)" : "var(--tool-run)";
  return (
    <div style={{ background: "var(--tool-card)", border: "1px solid var(--tool-line)", borderRadius: 11, padding: "16px 18px" }}>
      <div style={{ fontSize: 11, color: "var(--tool-muted)", marginBottom: 6 }}>{label}</div>
      <div style={{ fontSize: 26, fontWeight: 500, letterSpacing: "-.02em", color }}>{value.toLocaleString("ko-KR")}</div>
    </div>
  );
}

export default function PhotoResizeWorkspace({ selectedPaths, chat, canAutostart = false }: { selectedPaths?: readonly string[]; chat?: BridgeChatTaskHandoff; canAutostart?: boolean } = {}) {
  const { pick: pickPhotoFolder, error: folderPickerError } = usePhotoFolderPicker();
  const { currentLocalFolder: rootDir, setCurrentLocalFolder } = usePhotoStudioExecution();
  const scope = selectedPaths;
  const [longEdge, setLongEdge] = useState<number>(chat?.options.longEdge ?? 4000);
  const [quality, setQuality] = useState<number>(chat?.options.quality ?? 95);
  const [phase, setPhase] = useState<Phase>("idle");
  const [currentPath, setCurrentPath] = useState("");
  const [stats, setStats] = useState<PhotoResizeStats>(EMPTY_STATS);
  const [total, setTotal] = useState<number | null>(null);
  const [stopped, setStopped] = useState(false);
  const [notice, setNotice] = useState("");
  const [errOpen, setErrOpen] = useState(false);
  const [preview, setPreview] = useState<{ path: string; url: string }[] | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState<{ root: FileSystemDirectoryHandle; scope: typeof scope; destination: string; count: number } | null>(null);
  const stopFlagRef = useRef(false);
  const destination = resultFolderName({ longEdge, quality });
  const checkedCount = checked?.root === rootDir && checked?.scope === scope && checked?.destination === destination ? checked.count : undefined;
  const scopeReason = !rootDir ? "작업 폴더를 선택해 주세요." : scope?.length === 0 ? "선택된 JPG가 없습니다." : null;
  const previewReason = checking ? "변환할 사진을 확인하고 있습니다." : scopeReason;
  usePhotoToolProgress("리사이즈", !chat && (phase === "counting" || phase === "running" || phase === "stopping"), stats.completed + stats.skipped + stats.failed, total ?? 0, currentPath);

  useEffect(() => () => { preview?.forEach((entry) => URL.revokeObjectURL(entry.url)); }, [preview]);

  useEffect(() => {
    if (folderPickerError) setNotice(folderPickerError);
  }, [folderPickerError]);

  const selectFolder = async () => {
    if (scope) return;
    const handle = await pickPhotoFolder("readwrite");
    if (!handle) return;
    setCurrentLocalFolder(handle);
    setNotice("");
  };

  const previewTarget = async () => {
    if (!rootDir || previewReason) return;
    setChecking(true);
    setNotice("");
    setChecked(null);
    try {
      const count = scope ? (await resolveBridgeLocalJpgs(rootDir, scope)).length : await countSourcePhotos(rootDir, destination, () => false);
      setChecked({ root: rootDir, scope, destination, count });
      if (!count) setNotice("변환할 사진이 없습니다.");
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "변환할 사진을 확인하지 못했습니다.");
    } finally {
      setChecking(false);
    }
  };

  const start = async (command = chat) => {
    if (!rootDir || previewReason || phase === "running" || phase === "counting" || phase === "stopping" || checkedCount === 0) return;
    stopFlagRef.current = false;
    setStopped(false);
    setStats(EMPTY_STATS);
    setCurrentPath("");
    setTotal(null);
    setPreview(null);
    setPhase("counting");
    reportBridgeChatJob(command, "running", "리사이즈 대상을 확인하고 있습니다.", 0, chat?.count, stopFlagRef);
    try {
      const count = scope?.length ?? await countSourcePhotos(rootDir, resultFolderName({ longEdge, quality }), () => stopFlagRef.current);
      if (stopFlagRef.current) { reportBridgeChatJob(command, "cancelled", "리사이즈를 중지했습니다."); return; }
      setTotal(count);
      setPhase("running");
      const result = await runPhotoResize(rootDir, { longEdge, quality }, () => stopFlagRef.current, {
        onProgress: (path, nextStats) => {
          setCurrentPath(path);
          setStats(nextStats);
          reportBridgeChatJob(command, "running", path, nextStats.completed + nextStats.skipped + nextStats.failed, count);
        },
      }, scope);
      setStats(result);
      reportBridgeChatJob(command, stopFlagRef.current ? "cancelled" : result.failed ? "error" : "done",
        `리사이즈 ${result.completed}장 · 이미 있음 ${result.skipped}장 · 오류 ${result.failed}장`, result.completed + result.skipped + result.failed, count);
    } catch {
      reportBridgeChatJob(command, "error", "리사이즈에 실패했습니다. 폴더 접근 권한을 확인해 주세요.");
      setNotice("리사이즈 작업 중 오류가 발생했어요. 폴더 접근 권한을 확인해주세요.");
    } finally {
      setPhase("completed");
    }
  };

  useBridgeChatAutostart(chat, Boolean(rootDir && canAutostart && !scopeReason), start);
  usePhotoToolRunCommand(async (task) => {
    if (phase === "completed" && !stats.failed && !stopped && stats.completed + stats.skipped > 0) {
      reportBridgeChatJob(task, "done", "현재 폴더의 리사이즈를 이미 완료했습니다.");
      return;
    }
    if (previewReason) return previewReason;
    if (phase !== "idle") return "작업 창에서 변환 상태를 확인해 주세요.";
    if (checkedCount === 0) return "변환할 사진이 없습니다.";
    await start(task);
  });

  const stop = () => {
    stopFlagRef.current = true;
    setStopped(true);
    setPhase("stopping");
  };

  const reset = () => {
    setPhase("idle");
    setNotice("");
    setChecked(null);
    if (preview) { preview.forEach((entry) => URL.revokeObjectURL(entry.url)); setPreview(null); }
  };

  const openResultPreview = async () => {
    if (!rootDir || previewLoading) return;
    if (preview) { preview.forEach((entry) => URL.revokeObjectURL(entry.url)); setPreview(null); return; }
    setPreviewLoading(true);
    try {
      const resultDir = await rootDir.getDirectoryHandle(resultFolderName({ longEdge, quality }));
      const entries = await listResultPhotos(resultDir, PREVIEW_LIMIT);
      const withUrls = await Promise.all(entries.map(async (entry) => {
        const file = await entry.handle.getFile();
        return { path: entry.path, url: URL.createObjectURL(file) };
      }));
      setPreview(withUrls);
    } catch {
      setNotice("결과 폴더를 열지 못했어요.");
    } finally {
      setPreviewLoading(false);
    }
  };

  const header = (
    <header className={surfaceStyles.header}>
      <span className={surfaceStyles.headerIcon}><Scaling size={21} aria-hidden="true" /></span>
      <div><h2>사진 리사이즈</h2><p>{scope ? `선택 JPG ${scope.length.toLocaleString("ko-KR")}장의 해상도와 품질을 지정합니다.` : "해상도와 품질을 정해 폴더 전체 사진을 일괄 변환합니다."}</p></div>
      <span className={surfaceStyles.folder}><FolderOpen size={14} aria-hidden="true" />현재 작업 폴더: <strong>{rootDir?.name ?? "선택 안 됨"}</strong></span>
    </header>
  );

  if (phase === "counting") {
    return (
      <section className={surfaceStyles.surface}>
        {header}
        <div className={styles.aiPanel}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "40px 0", justifyContent: "center", color: "var(--tool-muted)" }}>
          <Loader2 size={18} className="spin-icon" />
          <span style={{ fontSize: 13 }}>폴더를 살펴보는 중…</span>
        </div>
        </div>
      </section>
    );
  }

  if (phase === "running" || phase === "stopping") {
    const done = stats.completed + stats.skipped + stats.failed;
    const percent = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
    return (
      <section className={surfaceStyles.surface}>
        {header}
        <div className={styles.aiPanel}>
        <div style={{ fontSize: 11.5, color: "var(--tool-muted)", marginBottom: 14 }}>
          {phase === "stopping" ? "중지하는 중…" : `변환 중 · ${percent}%${total ? ` (${done.toLocaleString("ko-KR")}/${total.toLocaleString("ko-KR")})` : ""}`}
        </div>
        <div style={{ background: "var(--tool-card)", border: "1px solid var(--tool-line)", borderRadius: 11, padding: 18, marginBottom: 16 }}>
          <div style={{ fontSize: 11, color: "var(--tool-muted)", marginBottom: 7 }}>현재 처리</div>
          <div style={{
            fontSize: 13.5, color: "var(--tool-text)", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
            whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", direction: "rtl", textAlign: "left",
          }}>{currentPath || "폴더를 검색하는 중…"}</div>
          <div style={{ height: 6, background: "var(--tool-line)", borderRadius: 3, marginTop: 16, overflow: "hidden" }}>
            <div style={{
              height: "100%", width: `${percent}%`, background: "var(--tool-accent)", borderRadius: 3,
              transition: "width 220ms ease",
            }} />
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10 }}>
          <StatBox label="완료" value={stats.completed} tone="ok" />
          <StatBox label="건너뜀" value={stats.skipped} tone="skip" />
          <StatBox label="실패" value={stats.failed} tone="fail" />
        </div>
        <div className={styles.aiActions}>
          <span />
          <div>
            <PhotoToolButton variant="cancel" onClick={stop} disabledReason={phase === "stopping" ? "현재 파일을 처리한 뒤 중지합니다." : null}>
              <Square size={14} />작업 중지
            </PhotoToolButton>
          </div>
        </div>
        </div>
      </section>
    );
  }

  if (phase === "completed") {
    return (
      <section className={surfaceStyles.surface}>
        {header}
        <div className={styles.aiPanel}>
        <div style={{ textAlign: "center", padding: "16px 0 20px" }}>
          <div style={{
            width: 52, height: 52, borderRadius: "50%", margin: "0 auto 14px", display: "flex",
            alignItems: "center", justifyContent: "center", color: "var(--tool-on-accent)",
            background: stopped ? "#6B7A78" : "var(--tool-accent)",
          }}>
            {stopped ? <OctagonMinus size={24} /> : <CheckCircle2 size={24} />}
          </div>
          <div style={{ fontSize: 20, fontWeight: 500, color: "var(--tool-text)" }}>{stopped ? "작업이 중지되었습니다" : "변환 완료"}</div>
          <div style={{ fontSize: 12.5, color: "var(--tool-muted)", marginTop: 6 }}>{longEdge}px · 품질 {quality}%</div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10, marginBottom: 16 }}>
          <StatBox label="완료" value={stats.completed} tone="ok" />
          <StatBox label="건너뜀" value={stats.skipped} tone="skip" />
          <StatBox label="실패" value={stats.failed} tone="fail" />
        </div>
        <div style={{
          display: "flex", gap: 10, alignItems: "center", background: "var(--tool-card)",
          border: "1px solid var(--tool-line)", borderRadius: 10, padding: "13px 16px", marginBottom: preview ? 10 : 16,
        }}>
          <FolderOpen size={16} color="var(--tool-muted)" />
          <span style={{ flex: 1, minWidth: 0, fontSize: 13, color: "var(--tool-text)", fontFamily: "ui-monospace, Menlo, monospace", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {rootDir?.name}/{resultFolderName({ longEdge, quality })}
          </span>
          <PhotoToolButton onClick={() => void openResultPreview()} disabledReason={previewLoading ? "변환 결과를 불러오고 있습니다." : null}>
            {previewLoading ? <Loader2 size={13} className="spin-icon" /> : null}
            {preview ? "닫기" : "결과 폴더 보기"}
          </PhotoToolButton>
        </div>
        {preview ? (
          <div style={{ marginBottom: 16 }}>
            {preview.length === 0 ? (
              <div style={{ fontSize: 12, color: "var(--tool-muted)", padding: "10px 2px" }}>결과 폴더가 비어 있어요.</div>
            ) : (
              <>
                <div style={{
                  display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(84px, 1fr))", gap: 8,
                  maxHeight: 260, overflowY: "auto", padding: 2,
                }}>
                  {preview.map((entry) => (
                    <div key={entry.path} style={{ borderRadius: 8, overflow: "hidden", background: "var(--tool-photo)", aspectRatio: "1 / 1" }} title={entry.path}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- FSA API가 준 로컬 blob URL이라 next/image 최적화 대상이 아니다 */}
                      <img src={entry.url} alt={entry.path} loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                    </div>
                  ))}
                </div>
                {preview.length >= PREVIEW_LIMIT ? (
                  <div style={{ fontSize: 11, color: "var(--tool-muted)", marginTop: 8 }}>
                    처음 {PREVIEW_LIMIT}장만 미리 보여드려요. 전체 파일은 실제 폴더에서 확인해주세요.
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : null}
        {stats.failures.length > 0 ? (
          <div style={{ border: "1px solid rgba(212,87,75,.35)", borderRadius: 10, overflow: "hidden", marginBottom: 16 }}>
            <div
              onClick={() => setErrOpen((v) => !v)}
              style={{ background: "var(--tool-warning-bg)", padding: "10px 15px", fontSize: 12.5, color: "var(--tool-run)", display: "flex", cursor: "pointer" }}
            >
              실패한 파일 {stats.failures.length}개 <span style={{ marginLeft: "auto", color: "var(--tool-muted)" }}>{errOpen ? "숨기기" : "보기"}</span>
            </div>
            {errOpen ? (
              <div style={{ padding: "6px 15px 12px" }}>
                {stats.failures.map((f) => (
                  <div key={f.path} style={{ padding: "8px 0", borderBottom: "1px solid var(--tool-line)", fontSize: 12, color: "var(--tool-muted)" }}>
                    <b style={{ fontWeight: 400, color: "var(--tool-text)", fontFamily: "ui-monospace, Menlo, monospace" }}>{f.path}</b>
                    <i style={{ fontStyle: "normal", color: "var(--tool-muted)", marginLeft: 10 }}>{f.reason}</i>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        <div className={styles.aiActions}>
          <span />
          <div><PhotoToolButton onClick={reset}>설정으로</PhotoToolButton></div>
        </div>
        </div>
      </section>
    );
  }

  return (
    <section className={surfaceStyles.surface} aria-label="사진 리사이즈">
      {header}
      <div className={surfaceStyles.layout}>
        <div className={surfaceStyles.controls}>
          <section className={surfaceStyles.section}>
            <h3>1. 폴더 선택</h3>
            <div className={styles.folderRow}>
              <span className={styles.folderState}><FolderOpen size={19} aria-hidden="true" />{rootDir?.name || "폴더가 선택되지 않았습니다."}</span>
              {!scope ? <PhotoToolButton disabled={checking} onClick={selectFolder}>폴더 선택</PhotoToolButton> : null}
            </div>
            {notice ? <p className={styles.inlineNotice} role="status">{notice}</p> : null}
          </section>
          <section className={surfaceStyles.section}>
            <h3>2. 옵션</h3>
            <ChipRow label="해상도" hint="긴 변 기준" value={longEdge} options={RESOLUTIONS} custom onSelect={setLongEdge} onCustom={setLongEdge} />
            <ChipRow label="JPEG 품질" value={quality} options={QUALITIES} onSelect={setQuality} />
          </section>
          <p style={{ fontSize: 11.5, color: "var(--tool-muted)", lineHeight: 1.8, margin: 0 }}>
            하위 폴더의 사진도 자동으로 처리합니다. 원본 사진은 변경되지 않습니다.<br />
            원본보다 작은 사진은 확대하지 않고 품질만 적용합니다.<br />
            이미 변환된 사진은 건너뜁니다.
          </p>
        </div>
        <aside className={surfaceStyles.preview}>
          <div className={surfaceStyles.previewHeading}><h3>3. 결과</h3><span>변환 전</span></div>
          <div className={surfaceStyles.stats}>
            <div className={surfaceStyles.stat}><small>완료</small><strong>0</strong></div>
            <div className={`${surfaceStyles.stat} ${surfaceStyles.statSkip}`}><small>건너뜀</small><strong>0</strong></div>
            <div className={`${surfaceStyles.stat} ${surfaceStyles.statDanger}`}><small>실패</small><strong>0</strong></div>
            <div className={surfaceStyles.stat}><small>예정</small><strong>{checkedCount ?? "—"}</strong></div>
          </div>
          {checkedCount !== undefined ? <p role="status">결과 폴더 {destination} · 변환 대상 {checkedCount.toLocaleString("ko-KR")}장</p> : null}
        </aside>
      </div>
      <footer className={surfaceStyles.actions}>
        <span>{rootDir ? "설정을 확인한 뒤 변환을 시작하세요." : "작업 폴더를 먼저 선택하세요."}</span>
        <div>
          <PhotoToolButton disabledReason={previewReason} onClick={() => void previewTarget()}>미리 확인</PhotoToolButton>
          <PhotoToolButton variant="primary" disabledReason={previewReason ?? (checkedCount === 0 ? "변환할 사진이 없습니다." : null)} onClick={() => void start()}>리사이즈 실행</PhotoToolButton>
        </div>
      </footer>
    </section>
  );
}
