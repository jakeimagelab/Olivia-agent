"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Download, ExternalLink, RefreshCw, Trash2, Upload } from "lucide-react";
import Link from "next/link";
import { useDesktopWindowRoute } from "@/lib/desktopWindowContext";
import { ApiResponseError, readApiResponse } from "@/lib/http/apiResponse";
import { PHOTO_PROJECTS_LABEL } from "@/lib/person-select/types";
import {
  KIOSK_API, kioskMediaUrl, kioskRequestTime,
  type KioskAdminPhoto, type KioskProject, type KioskRequest,
} from "@/lib/photo-share/kiosk/types";
import { KIOSK_PHOTO_ACCEPT, uploadKioskPhoto } from "@/lib/photo-share/kiosk/browserUpload";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";
import KioskProjectFields from "./KioskProjectFields";
import { KioskScreenController } from "./KioskScreenController";
import { KioskUploadCredentials } from "./KioskUploadCredentials";
import adminStyles from "./KioskAdmin.module.css";

const tabs = [
  { id: "requests", label: "요청 목록" },
  { id: "photos", label: "사진" },
  { id: "settings", label: "설정" },
  { id: "screen", label: "스크린 제어" },
] as const;

const DELETE_BATCH_SIZE = 6;

type PhotoDeletion = { photoId: string; storagePending: boolean };
type Details = { project: KioskProject; photos: KioskAdminPhoto[]; requests: KioskRequest[]; ok?: boolean };

function KioskPublicAddress({ slug, screen = false }: { slug: string; screen?: boolean }) {
  const url = "https://olivia.photoclinic.kr/k/" + encodeURIComponent(slug) + (screen ? "?screen=1" : "");
  const input = useRef<HTMLInputElement>(null);
  const [copiedAt, setCopiedAt] = useState(0);
  const [copyFailed, setCopyFailed] = useState(false);

  useEffect(() => {
    if (!copiedAt) return;
    const timer = window.setTimeout(() => setCopiedAt(0), 2000);
    return () => window.clearTimeout(timer);
  }, [copiedAt]);

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedAt(Date.now());
      setCopyFailed(false);
    } catch {
      setCopiedAt(0);
      setCopyFailed(true);
      input.current?.focus();
      input.current?.select();
    }
  }

  return (
    <div className={adminStyles.publicAddress}>
      <label className={styles.field}>
        {screen ? <span>스크린 주소</span> : <span>키오스크 주소 <span className={adminStyles.addressQualifier}>(아이패드용)</span></span>}
        <input ref={input} className={styles.input} value={url} readOnly onFocus={(event) => event.currentTarget.select()} />
      </label>
      <div className={adminStyles.publicAddressActions}>
        <button type="button" className={styles.secondary} onClick={() => void copyAddress()}>
          <span aria-live="polite">{copiedAt ? "복사됨" : "주소 복사"}</span>
        </button>
        <a className={styles.secondary} href={url} target="_blank" rel="noreferrer">
          {screen ? "스크린 열기" : "열기"}
        </a>
      </div>
      {copyFailed && <p className={styles.muted} role="status">선택된 주소를 직접 복사해 주세요.</p>}
    </div>
  );
}

function PhotoLink({ project, photo, name }: {
  project: KioskProject;
  photo: KioskAdminPhoto;
  name: string;
}) {
  return (
    <a className={adminStyles.photo} href={kioskMediaUrl(project.slug, photo.id, photo.asset_id)} target="_blank" rel="noreferrer">
      {/* Delivery URLs are already sized by the kiosk image service. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={kioskMediaUrl(project.slug, photo.id, photo.asset_id, true)} alt="" loading="lazy" />
      <span>{name}</span>
    </a>
  );
}

function PhotoNameForm({ photo, pending, save }: {
  photo: KioskAdminPhoto;
  pending: boolean;
  save: (name: string | null) => void;
}) {
  const [name, setName] = useState(photo.matched_name ?? "");
  const changed = name.trim() !== (photo.matched_name ?? "");
  return (
    <form className={adminStyles.nameForm} onSubmit={(event) => {
      event.preventDefault();
      if (changed) save(name.trim() || null);
    }}>
      <input className={styles.input} value={name} aria-label={photo.file_name + " 매칭 이름"}
        maxLength={80} onChange={(event) => setName(event.target.value)} />
      <button type="submit" className={styles.secondary} disabled={!changed || pending}>저장</button>
    </form>
  );
}

function PhotoGridSpanSelect({ photo, pending, save }: {
  photo: KioskAdminPhoto;
  pending: boolean;
  save: (span: 1 | 2 | null) => void;
}) {
  return (
    <div className={adminStyles.gridSpan}>
      <select className={styles.select} aria-label={photo.file_name + " 그리드 크기"}
        value={photo.grid_span_override === 2 ? 2 : 1} disabled={pending}
        onChange={(event) => save(event.currentTarget.value === "2" ? 2 : 1)}>
        <option value="1">개인 (1칸)</option>
        <option value="2">단체 (2칸)</option>
      </select>
    </div>
  );
}

export default function KioskAdmin({ projectId, initialTab = "requests" }: {
  projectId: string;
  initialTab?: typeof tabs[number]["id"];
}) {
  const windowRoute = useDesktopWindowRoute();
  const [details, setDetails] = useState<Details | null>(null);
  const [activeTab, setTab] = useState(initialTab);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [settingsVersion, setSettingsVersion] = useState(0);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [token, setToken] = useState<string>();
  const [authRequired, setAuthRequired] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const photoInput = useRef<HTMLInputElement>(null);
  const uploadTask = useRef<AbortController | null>(null);
  const api = KIOSK_API + "/" + projectId;

  useEffect(() => () => uploadTask.current?.abort(), [api]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(api, { cache: "no-store", signal: controller.signal });
        const data = await readApiResponse<Details>(response, "키오스크 프로젝트");
        if (controller.signal.aborted) return;
        setDetails(data);
        setAuthRequired(false);
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiResponseError && cause.status === 401) setAuthRequired(true);
        else setError(cause instanceof Error ? cause.message : "프로젝트를 불러오지 못했습니다.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [api, refresh]);

  async function changeProject<T extends { ok?: boolean; [key: string]: unknown }>(data: FormData | object) {
    const response = await fetch(api, data instanceof FormData ? { method: "PATCH", body: data } : {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    });
    return readApiResponse<T>(response, "키오스크 변경");
  }

  async function update<T extends { ok?: boolean; [key: string]: unknown }>(
    key: string,
    data: FormData | object,
    apply: (result: T) => void,
  ) {
    setPending(key);
    setError("");
    setNotice("");
    try {
      apply(await changeProject<T>(data));
    } catch (cause) {
      if (cause instanceof ApiResponseError && cause.status === 401) setAuthRequired(true);
      else setError(cause instanceof Error ? cause.message : "변경사항을 저장하지 못했습니다.");
      if (cause instanceof ApiResponseError && cause.status === 409 && key.startsWith("delete:")) {
        setRefresh((value) => value + 1);
      }
    } finally {
      setPending(null);
    }
  }

  function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !settingsDirty) return;
    void update<{ project: KioskProject }>("settings", new FormData(event.currentTarget), ({ project }) => {
      setDetails((current) => current && { ...current, project });
      if (Boolean(project.grid_mode_enabled) !== Boolean(details?.project.grid_mode_enabled)) {
        setLoading(true);
        setRefresh((value) => value + 1);
      }
      setSettingsVersion((version) => version + 1);
      setSettingsDirty(false);
      setNotice("설정을 저장했습니다.");
    });
  }

  const photoById = new Map(details?.photos.map((photo) => [photo.id, photo]));
  const requestedPhotoIds = new Set(details?.requests.flatMap((request) => request.items.map((item) => item.photo_id)));
  const project = details?.project;
  const tab = activeTab === "screen" && !project?.grid_mode_enabled ? "requests" : activeTab;
  const formTab = tab === "settings" || tab === "screen";
  const deletablePhotos = tab === "photos"
    ? (details?.photos ?? []).filter((photo) => !requestedPhotoIds.has(photo.id))
    : [];

  async function uploadPhotos(files: File[]) {
    if (!files.length || loading || pending || uploadTask.current) return;
    const controller = new AbortController();
    uploadTask.current = controller;
    setPending("upload");
    setError("");
    const failures: string[] = [];
    let added = 0;
    let skipped = 0;
    try {
      for (const [index, file] of files.entries()) {
        if (controller.signal.aborted) return;
        setNotice(`사진 업로드 중 ${index + 1}/${files.length} · ${file.name}`);
        try {
          const result = await uploadKioskPhoto(api, file, controller.signal);
          if (result.added) added++;
          else skipped++;
        } catch (cause) {
          if (controller.signal.aborted) return;
          failures.push(`${file.name} · ${cause instanceof Error ? cause.message : "업로드 실패"}`);
          if (cause instanceof ApiResponseError && cause.status === 401) {
            setAuthRequired(true);
            break;
          }
        }
      }
      if (controller.signal.aborted) return;
      const summary = [`사진 ${added}장 업로드`];
      if (skipped) summary.push(`같은 파일명 ${skipped}장 건너뜀`);
      if (failures.length) summary.push(`실패 ${failures.length}장`);
      const remaining = files.length - added - skipped - failures.length;
      if (remaining) summary.push(`미전송 ${remaining}장`);
      setNotice(summary.join(" · "));
      if (failures.length) setError(failures.join(" / "));
      setLoading(true);
      setRefresh((value) => value + 1);
    } finally {
      if (uploadTask.current === controller) {
        uploadTask.current = null;
        setPending(null);
      }
    }
  }

  function deletePhoto(photo: KioskAdminPhoto) {
    if (pending || requestedPhotoIds.has(photo.id) || !window.confirm(`“${photo.file_name}” 사진을 삭제할까요?`)) return;
    void update<PhotoDeletion>(
      `delete:${photo.id}`, { action: "delete-photo", id: photo.id },
      ({ photoId, storagePending }) => {
        setDetails((current) => current && { ...current, photos: current.photos.filter((row) => row.id !== photoId) });
        setNotice(storagePending
          ? "사진을 목록에서 삭제했습니다. 저장소 파일 삭제에 실패했습니다."
          : "키오스크와 저장소에서 사진을 삭제했습니다.");
      },
    );
  }

  async function deleteAllPhotos() {
    if (!project || pending || loading || deletablePhotos.length === 0) return;
    if (!window.confirm(
      "“" + project.title + "”의 사진 " + deletablePhotos.length + "장을 키오스크와 저장소에서 삭제할까요?\n"
      + "메일요청에 연결된 사진은 보존됩니다. 삭제한 사진은 복구할 수 없습니다.",
    )) return;

    setPending("delete:all");
    setError("");
    setNotice("");
    const deletedIds = new Set<string>();
    let protectedCount = (details?.photos.length ?? 0) - deletablePhotos.length;
    let storagePending = 0;
    let failed = 0;
    let needsAuthentication = false;

    try {
      for (let offset = 0; offset < deletablePhotos.length; offset += DELETE_BATCH_SIZE) {
        const batch = deletablePhotos.slice(offset, offset + DELETE_BATCH_SIZE);
        const results = await Promise.allSettled(batch.map(({ id }) =>
          changeProject<PhotoDeletion>({ action: "delete-photo", id }),
        ));
        for (const result of results) {
          if (result.status === "fulfilled") {
            deletedIds.add(result.value.photoId);
            if (result.value.storagePending) storagePending++;
          } else if (result.reason instanceof ApiResponseError && result.reason.status === 409) {
            protectedCount++;
          } else {
            failed++;
            if (result.reason instanceof ApiResponseError && result.reason.status === 401) needsAuthentication = true;
          }
        }
        if (needsAuthentication) {
          failed += deletablePhotos.length - offset - batch.length;
          break;
        }
      }
      setDetails((current) => current && {
        ...current, photos: current.photos.filter((photo) => !deletedIds.has(photo.id)),
      });
      setNotice("사진 " + deletedIds.size + "장 삭제"
        + (protectedCount ? " · 메일요청 연결 " + protectedCount + "장 보존" : "")
        + (storagePending ? " · 저장소 파일 삭제 실패 " + storagePending + "장" : ""));
      if (failed) setError(failed + "장을 삭제하지 못했습니다. 새로고침 후 다시 시도해 주세요.");
      if (needsAuthentication) setAuthRequired(true);
      else {
        setLoading(true);
        setRefresh((value) => value + 1);
      }
    } finally {
      setPending(null);
    }
  }

  return (
    <main className={formTab ? styles.shell + " " + adminStyles.settingsShell : styles.shell}>
      <section className={formTab ? styles.body + " " + adminStyles.settingsBody : styles.body}>
        <nav className={styles.crumb} aria-label="현재 위치">
          <Link className={styles.crumbBack} href="/person-select" onClick={(event) => {
            if (!windowRoute.navigate || event.metaKey || event.ctrlKey) return;
            event.preventDefault();
            windowRoute.navigate("/person-select", PHOTO_PROJECTS_LABEL);
          }}><ArrowLeft size={15} /> {PHOTO_PROJECTS_LABEL}</Link>
          <span aria-hidden="true">›</span><span>현장 키오스크</span>
        </nav>
        <header className={styles.titleRow}>
          <div>
            <h1 className={styles.title}>{project?.title ?? "현장 키오스크"}</h1>
            {project && <p className={styles.subtitle}>{project.event_name}</p>}
          </div>
          {project && !authRequired && tab !== "screen" && (
            <a className={styles.secondary} href={"/k/" + project.slug} target="_blank" rel="noreferrer">
              <ExternalLink size={15} /> 키오스크 열기
            </a>
          )}
        </header>
        {error && <div className={styles.warning} role="alert">{error}</div>}
        {authRequired && (
          <div className={styles.warning} role="alert">프로젝트를 불러오지 못했습니다. Olivia 로그인 상태를 확인해 주세요.</div>
        )}
        {notice && <div className={styles.notice} role="status">{notice}</div>}
        {loading && !project && !authRequired && <div className={styles.loading}>프로젝트를 불러오는 중입니다.</div>}
        {details && project && (
          <div hidden={authRequired}>
            <div className={adminStyles.toolbar}>
              <div className={styles.segment + " " + adminStyles.adminTabs + (formTab ? " " + adminStyles.settingsTabs : "")}
                role="group" aria-label="키오스크 관리 화면">
                {tabs.filter(({ id }) => id !== "screen" || project.grid_mode_enabled).map(({ id, label }) => (
                  <button type="button" key={id} aria-pressed={tab === id} onClick={() => setTab(id)}
                    className={tab === id ? styles.segmentActive : undefined}>{label}</button>
                ))}
              </div>
              <div className={tab === "photos" ? styles.actions + " " + adminStyles.photoActions : styles.actions}>
                {tab === "photos" && <>
                  <input ref={photoInput} type="file" multiple accept={KIOSK_PHOTO_ACCEPT} hidden
                    aria-label="업로드할 사진 선택" onChange={(event) => {
                      const files = Array.from(event.currentTarget.files ?? []);
                      event.currentTarget.value = "";
                      void uploadPhotos(files);
                    }} />
                  <button type="button" className={styles.primary} disabled={loading || pending !== null}
                    onClick={() => photoInput.current?.click()} title="OCR 없이 JPG, PNG, WebP 사진을 여러 장 올립니다.">
                    <Upload size={15} aria-hidden="true" />{pending === "upload" ? "업로드 중…" : "사진 업로드"}
                  </button>
                </>}
                {!formTab && <button className={styles.secondary} type="button" disabled={loading || pending !== null} onClick={() => {
                  setError("");
                  setLoading(true);
                  setRefresh((value) => value + 1);
                }}><RefreshCw size={15} /> 새로고침</button>}
                {tab === "photos" && <button type="button" className={styles.danger}
                  disabled={loading || pending !== null || deletablePhotos.length === 0} onClick={() => void deleteAllPhotos()}>
                  <Trash2 size={15} aria-hidden="true" />{pending === "delete:all" ? "사진 삭제 중…" : "사진 전체 삭제"}
                </button>}
                {tab === "requests" && <a className={styles.primary} href={api + "/export"} download>
                  <Download size={15} /> 엑셀 다운로드
                </a>}
              </div>
            </div>
            {tab === "requests" && (
              <section className={styles.panel} aria-label="요청 목록">
                {details.requests.length ? (
                  <div className={styles.tableWrap}>
                    <table className={styles.table + " " + adminStyles.table}>
                      <thead><tr>{["요청시각 (KST)", "성함", "소속", "연락처", "메일", "요청 사진", "처리 상태"].map((label) =>
                        <th key={label} scope="col">{label}</th>)}</tr></thead>
                      <tbody>{details.requests.map((request) => (
                        <tr key={request.id}>
                          <td className={adminStyles.nowrap}>{kioskRequestTime(request.created_at)}</td>
                          <td>{request.name}</td><td>{request.organization || "—"}</td>
                          <td className={adminStyles.nowrap}>{request.phone}</td><td>{request.email}</td>
                          <td><ul className={adminStyles.photos}>{request.items.map((item) => {
                            const photo = photoById.get(item.photo_id);
                            return <li key={item.photo_id}>{photo ? <PhotoLink project={project} photo={photo} name={item.file_name} /> : item.file_name}</li>;
                          })}</ul></td>
                          <td>
                            <label className={adminStyles.statusToggle}>
                              <input type="checkbox" checked={Boolean(request.sent_at)} disabled={pending !== null}
                                aria-label={request.name + " 발송완료"} onChange={(event) => {
                                  void update<{ request: Pick<KioskRequest, "id" | "sent_at"> }>(
                                    request.id, { action: "request", id: request.id, sent: event.target.checked },
                                    ({ request: changed }) => setDetails((current) => current && {
                                      ...current,
                                      requests: current.requests.map((row) => row.id === changed.id ? { ...row, ...changed } : row),
                                    }),
                                  );
                                }} />
                              {request.sent_at ? "발송완료" : "미발송"}
                            </label>
                          </td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                ) : <div className={styles.loading}>접수된 메일요청이 없습니다.</div>}
              </section>
            )}
            {tab === "photos" && (
              <section className={styles.panel} aria-label="업로드한 사진">
                {details.photos.length ? (
                  <div className={styles.tableWrap}>
                    <table className={styles.table + " " + adminStyles.table}>
                      <thead><tr>
                        {["파일명", "명찰 OCR", "상태", "매칭 이름"].map((label) => <th key={label} scope="col">{label}</th>)}
                        {project.grid_mode_enabled && <th scope="col">그리드 크기</th>}
                        <th scope="col">관리</th>
                      </tr></thead>
                      <tbody>{details.photos.map((photo) => (
                        <tr key={photo.id}>
                          <td><PhotoLink project={project} photo={photo} name={photo.file_name} /></td>
                          <td className={adminStyles.ocrText}>{photo.ocr_text || "—"}</td>
                          <td><span className={styles.status + (photo.match_status === "확정" ? "" : " " + styles.statusPending)}>
                            {photo.match_status === "확인필요" && !photo.ocr_text && !photo.matched_name ? "이름 미지정" : photo.match_status}
                          </span></td>
                          <td><PhotoNameForm key={photo.matched_name ?? ""} photo={photo} pending={pending !== null} save={(name) => {
                            void update<{ photo: Pick<KioskAdminPhoto, "id" | "matched_name" | "match_status"> }>(
                              photo.id, { action: "photo", id: photo.id, matched_name: name },
                              ({ photo: changed }) => setDetails((current) => current && {
                                ...current,
                                photos: current.photos.map((row) => row.id === changed.id ? { ...row, ...changed } : row),
                              }),
                            );
                          }} /></td>
                          {project.grid_mode_enabled && <td>
                            <PhotoGridSpanSelect photo={photo} pending={pending !== null || loading} save={(span) => {
                              void update<{ photo: Pick<KioskAdminPhoto, "id" | "grid_span_override" | "grid_slot" | "grid_span"> }>(
                                "grid-span:" + photo.id, { action: "photo-grid-span", id: photo.id, grid_span_override: span },
                                ({ photo: changed }) => setDetails((current) => current && {
                                  ...current,
                                  photos: current.photos.map((row) => row.id === changed.id ? { ...row, ...changed } : row),
                                }),
                              );
                            }} />
                          </td>}
                          <td className={adminStyles.nowrap}>{requestedPhotoIds.has(photo.id) ? "요청 연결됨" : (
                            <button type="button" className={styles.danger} disabled={pending !== null}
                              aria-label={photo.file_name + " 삭제"} onClick={() => deletePhoto(photo)}>
                              {pending === `delete:${photo.id}` ? "삭제 중…" : "삭제"}
                            </button>
                          )}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                ) : <div className={styles.loading}>업로드한 사진이 없습니다.</div>}
              </section>
            )}
            {tab === "screen" && project.grid_mode_enabled && !authRequired && (
              <section className={styles.panel + " " + adminStyles.settingsPanel} aria-label="스크린 제어">
                <h2>스크린 제어</h2>
                <p className={adminStyles.screenInstructions}>
                  상영용 기기에서 스크린 주소를 열고 전체화면으로 전환해 두세요. 재생과 복귀는 여기서 조작합니다.
                </p>
                <KioskPublicAddress slug={project.slug} screen />
                <KioskScreenController endpoint={api + "/presentation"} setAuthRequired={setAuthRequired} />
              </section>
            )}
            <div className={adminStyles.settingsStack} hidden={tab !== "settings"}>
              <section className={styles.panel + " " + adminStyles.settingsPanel}>
                <h2>행사 설정</h2>
                <KioskPublicAddress slug={project.slug} />
                <form key={project.id + ":" + settingsVersion} onSubmit={saveSettings}>
                  <fieldset className={adminStyles.settingsFieldset} disabled={pending !== null}>
                    <KioskProjectFields project={project} onDirtyChange={setSettingsDirty} />
                    <div className={adminStyles.settingsFooter}>
                      {settingsDirty && <span className={adminStyles.unsaved} role="status">변경사항 있음</span>}
                      <button className={styles.primary} type="submit" disabled={!settingsDirty || pending !== null}>
                        {pending === "settings" ? "저장 중…" : "설정 저장"}
                      </button>
                    </div>
                  </fieldset>
                </form>
              </section>
              <section className={styles.panel + " " + adminStyles.settingsPanel}>
                <h2>노트북 업로더</h2>
                <KioskUploadCredentials key={token ?? project.id} projectId={project.id} token={token} />
                <div className={styles.formActions}>
                  <button className={styles.secondary} type="button" disabled={pending !== null} onClick={() => {
                    if (!window.confirm("재발급과 동시에 기존 토큰이 만료됩니다. 재발급할까요?")) return;
                    void update<{ uploadToken: string }>("token", { action: "rotate-token" },
                      ({ uploadToken }) => setToken(uploadToken));
                  }}>업로드 토큰 재발급</button>
                </div>
              </section>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
