"use client";

import { FolderOpen, Monitor, Server, Sparkles, Upload, UserRound, UsersRound, X } from "lucide-react";

import type { PersonSelectAdminPerson } from "@/lib/person-select/adminPerson";
import { isPersonSelectDeliveryKind, PERSON_SELECT_GALLERY_KIND_LABELS, PERSON_SELECT_GALLERY_KINDS, type PersonSelectDeliveryMode } from "@/lib/person-select/gallery";
import type { PersonSelectImportLayout } from "@/lib/person-select/localImport";
import { PersonSelectGroupPhotoUpload } from "@/components/person-select/admin/PersonSelectGroupPhotoUpload";
import { DeliveryImportResult } from "@/components/person-select/upload/DeliveryImportResult";
import { useDesktopAppLauncher } from "@/components/olivia-os/useDesktopAppLauncher";
import { useDesktopWindowMode } from "@/lib/desktopWindowContext";
import { storePhotoRetouchHandoff } from "@/lib/photo-retouch/handoff";
import type { usePersonSelectImportController } from "@/components/person-select/admin/hooks/usePersonSelectImportController";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";

function uploadCancelLabel(state: "requesting" | "requested" | null) {
  if (state === "requested") return "취소 요청됨";
  return state === "requesting" ? "취소 중" : "업로드 취소";
}

export function PersonSelectUploadPanel({
  controller,
  currentLayout,
  onLayoutChange,
  isShared,
  deliveryMode,
  workerOnline,
  people,
  sourceRelativePath,
  eventId,
}: {
  controller: ReturnType<typeof usePersonSelectImportController>;
  currentLayout: PersonSelectImportLayout;
  onLayoutChange: (layout: PersonSelectImportLayout) => void;
  isShared: boolean;
  deliveryMode?: PersonSelectDeliveryMode;
  workerOnline: boolean | null;
  people: PersonSelectAdminPerson[];
  sourceRelativePath: string | null | undefined;
  eventId: string;
}) {
  const desktopWindowMode = useDesktopWindowMode();
  const launchApp = useDesktopAppLauncher();
  const {
    path,
    setPath,
    sourceMode,
    setSourceMode,
    uploadKind,
    setUploadKind,
    localFolderName,
    localScan,
    localInputRef,
    jobId,
    result,
    deliveryJobId,
    deliveryBusy,
    deliveryKind,
    setDeliveryKind,
    deliveryResult,
    deliveryAssignments,
    eventUploadJob,
    localBusy,
    scanningLocal,
    remoteBusy,
    canCancelLocal,
    cancelingLocal,
    remoteCancelState,
    cancelLocalImport,
    cancelRemoteImport,
    localProgress,
    setPickerOpen,
    selectLocalFolder,
    selectLocalFileList,
    startImport,
    startDeliveryImport,
    cancelDeliveryImport,
    deliveryCancelState,
    assignDelivery,
    resumeLocalImport,
    clearLocalSelection,
    updateDeliveryAssignment,
    colorMatchJobId,
    groupPhotoUpload,
  } = controller;
  const isSchool = currentLayout === "school";
  const originalBusy = localBusy || remoteBusy || cancelingLocal;
  const isLocal = sourceMode === "local";
  const canCancelOriginal = isLocal ? canCancelLocal : Boolean(jobId);
  const originalCancelState = isLocal ? (cancelingLocal ? "requesting" : null) : remoteCancelState;
  const groupFolders = Array.isArray(result?.groupFolders) ? (result.groupFolders as unknown[]).map(String) : [];
  const unnamedFolders = Array.isArray(result?.unnamedFolders) ? (result.unnamedFolders as unknown[]).map(String) : [];
  const openPhotoRetouching = () => {
    if (!path || typeof window === "undefined") return;
    const handoff = storePhotoRetouchHandoff(window.sessionStorage, {
      sourcePath: path,
      selectedFileNames: [],
      returnPath: `/person-select/${eventId}?panel=upload`,
    });
    const href = `/photo-retouching?tab=match&handoff=${encodeURIComponent(handoff)}`;
    if (desktopWindowMode) launchApp(href, "사진 보정");
    else window.location.assign(href);
  };

  if (deliveryMode === "gallery") return <div className={styles.uploadGrid}>
    <section className={styles.uploadCard}>
      <h2>행사 사진 올리기</h2>
      <div className={styles.field}>
        <label htmlFor="gallery-delivery-kind">사진 종류</label>
        <select id="gallery-delivery-kind" className={styles.select} value={deliveryKind} disabled={deliveryBusy}
          onChange={(event) => setDeliveryKind(isPersonSelectDeliveryKind(event.target.value) ? event.target.value : "")}>
          <option value="">사진 종류를 선택하세요</option>
          {PERSON_SELECT_GALLERY_KINDS.map((kind) => <option key={kind} value={kind}>{PERSON_SELECT_GALLERY_KIND_LABELS[kind]}</option>)}
        </select>
      </div>
      {workerOnline === false ? <div className={styles.warning}>Mac Studio가 꺼져 있어요. 켜진 뒤 다시 시도해 주세요.</div> : null}
      <div className={styles.selectedPath}>{path || "Mac Studio에서 사진 폴더를 선택해 주세요."}</div>
      <button type="button" className={styles.secondary} disabled={workerOnline !== true || deliveryBusy}
        onClick={() => { setSourceMode("remote"); setPickerOpen(true); }}><FolderOpen size={15} />폴더 선택</button>
      <label className={styles.field} style={{ marginTop: 14 }}>폴더 경로
        <input className={styles.input} value={path} onChange={(event) => setPath(event.target.value)} disabled={deliveryBusy} />
      </label>
      <div className={styles.formActions}>
        <button type="button" className={styles.primary} disabled={workerOnline !== true || !deliveryKind || !path || deliveryBusy}
          onClick={() => void startDeliveryImport()}><Upload size={15} />{deliveryBusy ? "처리 중" : "행사 사진 올리기"}</button>
      </div>
      {deliveryResult ? <DeliveryImportResult result={deliveryResult} people={people} isShared={false} gallery
        assignments={deliveryAssignments} busy={deliveryBusy || workerOnline !== true} onRetry={() => void startDeliveryImport()}
        onAssignmentChange={updateDeliveryAssignment} onAssign={(deliveryId) => void assignDelivery(deliveryId)} /> : null}
    </section>
    <aside className={styles.uploadCard}>
      <h2>사진 종류별 공개 범위</h2>
      <p className={styles.summary}>포토존·클로즈업은 파일명 앞 이름과 폴더 이름으로 참석자를 찾습니다. 연결하지 못한 사진은 업로드 결과에서 참석자를 지정할 수 있습니다.</p>
      <p className={styles.summary}>단체사진은 모든 참석자가 원본을 받을 수 있습니다. 강연·스케치는 미리보기만 공개합니다.</p>
    </aside>
  </div>;

  return <div className={styles.uploadGrid}>
    <section className={styles.uploadCard}>
      <h2>폴더에서 사진 올리기</h2>
      <div className={styles.segment} style={{ margin: "6px 0 16px" }}>
        <button type="button" disabled={deliveryBusy} className={uploadKind === "original" ? styles.segmentActive : ""} onClick={() => setUploadKind("original")}>원본 올리기</button>
        <button type="button" disabled={originalBusy} className={uploadKind === "delivery" ? styles.segmentActive : ""} onClick={() => { setUploadKind("delivery"); setSourceMode("remote"); }}>보정본 올리기</button>
      </div>
      {uploadKind === "original" ? <>
        {!isShared ? <PersonSelectGroupPhotoUpload controller={groupPhotoUpload} /> : null}
        <div className={styles.field}><label>사진이 있는 위치</label><div className={styles.segment} style={{ margin: "6px 0 12px" }}>{([["local", "이 기기", Monitor], ["remote", "Mac Studio", Server]] as const).map(([key, label, Icon]) => <button type="button" key={key} disabled={originalBusy} className={sourceMode === key ? styles.segmentActive : ""} onClick={() => setSourceMode(key)}><Icon size={15} />{label}</button>)}</div></div>
        <div className={styles.segment} style={{ margin: "6px 0 12px" }}>{(isShared ? [["project", "프로젝트 전체 폴더", UsersRound]] as const : [["person-folders", "이름 폴더 (고객별 하위 폴더 포함)", UserRound], ["school", "학교 (선생님프로필·담임선생님)", UsersRound]] as const).map(([key, label, Icon]) => <button type="button" key={key} disabled={originalBusy} className={currentLayout === key ? styles.segmentActive : ""} onClick={() => { onLayoutChange(key); clearLocalSelection(); }}><Icon size={15} />{label}</button>)}</div>
        <p className={styles.summary}>{sourceMode === "local" ? "지금 Olivia를 연 기기" : "Mac Studio"}에서 {isShared ? "프로젝트" : isSchool ? "학교전달" : "촬영"} 폴더를 골라 썸네일과 1600px 미리보기만 올립니다.</p>
        {sourceMode === "remote" && workerOnline === false ? <div className={styles.warning}>Mac Studio가 꺼져 있어요. 켜진 뒤 다시 시도해 주세요.</div> : null}
        <div className={styles.selectedPath}>{sourceMode === "local" ? localFolderName || "선택된 로컬 폴더가 없습니다." : path || "선택된 Mac Studio 폴더가 없습니다."}</div>
        <input ref={(input) => { localInputRef.current = input; input?.setAttribute("webkitdirectory", ""); input?.setAttribute("directory", ""); }} type="file" accept="image/jpeg,.jpg,.jpeg" multiple className={styles.hiddenInput} onChange={(event) => selectLocalFileList(event.currentTarget.files)} />
        <div className={styles.actions} style={{ justifyContent: "flex-start" }}>
          <button type="button" className={styles.secondary} disabled={originalBusy || (!isLocal && workerOnline === false)}
            onClick={() => isLocal ? void selectLocalFolder() : setPickerOpen(true)}>
            <FolderOpen size={15} />{isLocal && eventUploadJob?.needs_file_reselection ? "같은 폴더 다시 선택" : "폴더 선택"}
          </button>
          <button type="button" className={styles.primary} disabled={originalBusy || (isLocal ? !localScan?.files.length : workerOnline === false || !path)}
            onClick={() => void startImport()}>
            <Upload size={15} />{scanningLocal ? "하위 폴더 확인 중" : originalBusy ? "업로드 진행 중" : isLocal && eventUploadJob?.needs_file_reselection ? "남은 사진 이어서 올리기" : "사진 올리기"}
          </button>
          {canCancelOriginal ? <button type="button" className={styles.secondary} disabled={Boolean(originalCancelState)}
            onClick={() => void (isLocal ? cancelLocalImport() : cancelRemoteImport())}>
            <X size={15} aria-hidden="true" />{uploadCancelLabel(originalCancelState)}
          </button> : null}
        </div>
        {sourceMode === "local" && localScan ? <p className={styles.summary}>하위 폴더 {(localScan.folderCount ?? 0).toLocaleString()}개 · 올릴 JPG {localScan.files.length.toLocaleString()}장{localScan.groupFolders.length ? ` · 그룹 폴더 ${localScan.groupFolders.length}개 제외` : ""}{localScan.unnamedFolders.length ? ` · 이름 미변경 ${localScan.unnamedFolders.length}개 제외` : ""}</p> : null}
        {isLocal && !scanningLocal && localBusy && localProgress.total > 0 ? <div className={styles.result}>로컬 사진 {localProgress.current.toLocaleString()} / {localProgress.total.toLocaleString()}장 처리 중{localProgress.fileName ? ` · ${localProgress.fileName}` : ""}</div> : null}
        {sourceMode === "local" && eventUploadJob?.status === "paused" ? <div className={styles.warning}>업로드가 일시정지됐어요. {!eventUploadJob.needs_file_reselection ? <button type="button" className={styles.secondary} disabled={cancelingLocal} onClick={() => void resumeLocalImport()}>계속</button> : null}</div> : null}
        {sourceMode === "local" && eventUploadJob?.needs_file_reselection && !localScan?.files.length ? <div className={styles.warning}>새로고침 뒤에는 브라우저가 로컬 파일 권한을 잃습니다. 같은 원본 폴더를 다시 선택하면 이미 성공한 사진은 건너뛰고 이어서 올립니다.</div> : null}
        {isLocal && !originalBusy && !eventUploadJob?.needs_file_reselection && !localScan?.files.length ? <p className={styles.disabledReason}>{localScan ? "올릴 JPG가 없습니다. 폴더 구조와 사진 형식을 확인해 주세요." : "사진을 올리려면 이 기기의 폴더를 먼저 선택하세요."}</p> : null}
        {sourceMode === "remote" && !path && workerOnline !== false ? <p className={styles.disabledReason}>사진을 올리려면 Mac Studio의 {isSchool ? "학교전달" : "촬영"} 폴더를 먼저 선택하세요.</p> : null}
        {sourceMode === "remote" ? <div className={styles.field} style={{ marginTop: 20 }}><label>경로 직접 입력</label><input className={styles.input} value={path} disabled={originalBusy} onChange={(event) => setPath(event.target.value)} placeholder={isSchool ? "/Users/jakemacstudio/UGnasync/.../학교전달" : "/Volumes/Agentstation(M.2SSD)/.../1031_촬영폴더"} /><small className={styles.summary}>Mac Studio의 폴더 경로를 그대로 붙여넣어도 돼요.</small></div> : null}
        {sourceMode === "local" && !sourceRelativePath ? <p className={styles.summary}>RAW 매칭은 같은 원본 폴더를 Mac Studio 위치에서 다시 선택해 사진 올리기를 실행하면 연결됩니다. 이미 올라온 사진은 건너뜁니다.</p> : null}
        {result ? <div className={styles.result} role="status">{result.photoCount !== undefined ? <><div>{`${typeof result.folderCount === "number" ? `하위 폴더 ${result.folderCount.toLocaleString()}개 · ` : ""}사진 ${Number(result.photoCount).toLocaleString()}장 · 저장 완료 ${Number(result.importedCount ?? eventUploadJob?.success_count ?? 0).toLocaleString()}장 · 실패 ${Number(result.failedCount ?? 0).toLocaleString()}장`}</div>{result.message ? <div>{String(result.message)}</div> : null}{Array.isArray(result.skippedFolders) && result.skippedFolders.length ? <div className={styles.skippedFolders}>건너뛴 폴더: {result.skippedFolders.map(String).join(" / ")}</div> : null}{unnamedFolders.length ? <div className={styles.warning}>이름을 아직 안 바꾼 폴더라 올리지 않았어요: {unnamedFolders.join(" / ")}</div> : null}{groupFolders.length ? <div className={styles.skippedFolders}>그룹 사진은 고객에게 올리지 않았어요: {groupFolders.join(" / ")}</div> : null}</> : String(result.message || result.error || "처리 중이에요.")}</div> : null}
      </> : <>
        <div className={styles.notice}>보정 완료 JPG/JPEG 폴더를 Mac Studio에서 선택합니다. 로컬 SSD·동기화 폴더·NAS를 모두 사용할 수 있습니다. 고객별 50장 이하는 고화질 원본을 private Storage로 전달하고, 51장 이상은 미리보기만 올린 뒤 최종 확인 후 원본 위치에서 ZIP으로 전달합니다.</div>
        {workerOnline === false ? <div className={styles.warning}>Mac Studio가 꺼져 있어요. 켜진 뒤 다시 시도해 주세요.</div> : null}
        <div className={styles.deliveryStep}><span className={styles.stepNumber}>1</span><div><strong>보정본 폴더 선택</strong><p className={styles.summary}>원본 보정본 폴더는 바꾸지 않고 색 맞춤 결과를 옆 폴더에 만듭니다.</p></div></div>
        <div className={styles.selectedPath}>{path || "선택된 Mac Studio 보정본 폴더가 없습니다."}</div>
        <div className={styles.actions} style={{ justifyContent: "flex-start" }}><button className={styles.secondary} disabled={workerOnline === false || deliveryBusy || Boolean(colorMatchJobId)} onClick={() => setPickerOpen(true)}><FolderOpen size={15} />폴더 선택</button></div>
        <div className={styles.field} style={{ marginTop: 18 }}><label>경로 직접 입력</label><input className={styles.input} value={path} disabled={deliveryBusy} onChange={(event) => setPath(event.target.value)} placeholder="/Volumes/Agentstation(M.2SSD)/.../보정본" /><small className={styles.summary}>Mac Studio에서 보이는 폴더 경로를 입력합니다. Vercel 서버를 거쳐 파일을 전송하지 않습니다.</small></div>
        <div className={styles.deliveryStep}><span className={styles.stepNumber}>2</span><div><strong>사진보정 앱에서 색 맞춤</strong><p className={styles.summary}>선택한 폴더를 사진보정 앱으로 넘겨 밝기와 얼굴·바디 톤을 맞춥니다.</p></div></div>
        <div className={styles.actions} style={{ justifyContent: "flex-start" }}><button type="button" className={styles.secondary} disabled={!path || workerOnline !== true || deliveryBusy} onClick={openPhotoRetouching}><Sparkles size={15} />사진보정에서 색 맞춤</button></div>
        {!path ? <p className={styles.disabledReason}>보정본 폴더를 먼저 선택하세요.</p> : workerOnline !== true ? <p className={styles.disabledReason}>Mac Studio가 꺼져 있어요.</p> : null}
        <div className={styles.deliveryStep}><span className={styles.stepNumber}>4</span><div><strong>보정본 올리기</strong><p className={styles.summary}>결과를 확인한 뒤 2000px 미리보기를 올립니다. 고화질 전달 방식은 고객별 장수로 자동 결정됩니다.</p></div></div>
        <div className={styles.actions} style={{ justifyContent: "flex-start" }}>
          <button type="button" className={styles.primary} disabled={workerOnline !== true || !path || deliveryBusy || Boolean(colorMatchJobId)}
            onClick={() => void startDeliveryImport()}>
            <Upload size={15} />{deliveryBusy ? "보정본 올리는 중" : "보정본 올리기"}
          </button>
          {deliveryJobId ? <button type="button" className={styles.secondary} disabled={Boolean(deliveryCancelState)}
            onClick={() => void cancelDeliveryImport()}>
            <X size={15} aria-hidden="true" />{uploadCancelLabel(deliveryCancelState)}
          </button> : null}
        </div>
        {deliveryResult ? <DeliveryImportResult result={deliveryResult} people={people} isShared={isShared} assignments={deliveryAssignments} busy={deliveryBusy} onRetry={() => void startDeliveryImport()} onAssignmentChange={updateDeliveryAssignment} onAssign={(deliveryId) => void assignDelivery(deliveryId)} /> : null}
      </>}
    </section>
    <aside className={styles.uploadCard}><h2>{uploadKind === "delivery" ? "보정본 연결 기준" : "가져오는 항목"}</h2>{uploadKind === "delivery" ? <><div className={styles.notice}>촬영시각 일치 → 파일명 앞 이름 → 상위 폴더 이름 순으로 고객과 연결합니다.<br />연결하지 못한 파일은 업로드 결과에서 직접 지정할 수 있습니다.</div><div className={styles.colorMatchGuide}><h3>색 맞춤 순서</h3>{["보정본 폴더 선택", "사진보정 앱에서 색 맞춤", "결과 확인", "보정본 올리기"].map((label, index) => <div key={label}><span className={styles.stepNumber}>{index + 1}</span><p><strong>{label}</strong>{index === 0 ? "원본은 읽기만 합니다." : index === 1 ? "사진보정 앱에서 실제 피부 픽셀을 측정합니다." : index === 2 ? "차이와 미리보기를 확인합니다." : "확인한 결과만 고객에게 올립니다."}</p></div>)}</div><p className={styles.summary}>같은 파일명을 다시 올리면 새 버전으로 보관합니다. 고객이 수정 요청한 사진은 새 버전이 올라오면 “수정됨”으로 표시됩니다.</p></> : isShared ? <><div className={styles.notice}>선택한 폴더와 모든 하위 폴더의 JPG·JPEG를 원래 폴더 구조로 가져옵니다.<br />사람 계정이나 개인별 PIN은 만들지 않습니다.</div><p className={styles.summary}>원본과 RAW는 업로드하지 않습니다. 상대경로를 보존한 480px 썸네일과 1600px 미리보기만 private Storage에 저장합니다.</p></> : isSchool ? <><div className={styles.notice}>선생님프로필 → 사람 이름으로 연결<br />담임선생님 → 반 단위로 등록 후 아래에서 연결</div><p className={styles.summary}>이름·반 폴더 아래의 모든 JPG·JPEG를 가져옵니다. 학생사진 폴더는 제외합니다.<br />원본은 업로드하지 않습니다. 480px 썸네일과 1600px 미리보기만 private Storage에 저장합니다.</p></> : <><div className={styles.notice}>김춘자 / 이지영 … 폴더 이름 → 로그인 이름<br />이름 폴더와 모든 하위 폴더의 JPG·JPEG → 그 사람만 보는 사진<br />그룹1, 그룹2 … → 단체사진 폴더 추가로 올리기<br />개인1, 개인2 … → 이름을 바꾼 뒤 다시 올리기</div><p className={styles.summary}>원본과 RAW는 업로드하지 않습니다. 480px 썸네일과 1600px 미리보기만 private Storage에 저장합니다.<br />RAW 매칭은 각 이름 폴더 안에서 같은 파일 이름의 RAW를 찾아 촬영 폴더/Selected_RAW/이름 으로 복사합니다.</p></>}</aside>
  </div>;
}
