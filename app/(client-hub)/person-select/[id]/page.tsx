"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import dynamic from "next/dynamic";
import { useParams, useRouter } from "next/navigation";

import PhotoSourcePicker from "@/components/photo-classifier/PhotoSourcePicker";
import { PersonSelectAdminBridgeWorkspace } from "@/components/person-select/admin/PersonSelectAdminBridgeWorkspace";
import { PersonSelectGalleryPhotoAssignments } from "@/components/person-select/admin/PersonSelectGalleryPhotoAssignments";
import type { GallerySettingsDrawer } from "@/components/person-select/admin/PersonSelectGallerySettings";
import { PersonSelectSettingsPanel } from "@/components/person-select/admin/PersonSelectSettingsPanel";
import { PersonSelectUploadPanel } from "@/components/person-select/admin/PersonSelectUploadPanel";
import { PinListDialog } from "@/components/person-select/admin/PinListDialog";
import { ProjectRawMatchPanel } from "@/components/person-select/admin/ProjectRawMatchPanel";
import { RawMatchDialog, RawMatchResult } from "@/components/person-select/admin/RawMatchControls";
import { SelectionSyncDialog } from "@/components/person-select/admin/SelectionSyncDialog";
import { usePersonSelectAdminMarks } from "@/components/person-select/admin/hooks/usePersonSelectAdminMarks";
import { usePersonSelectAdminData } from "@/components/person-select/admin/hooks/usePersonSelectAdminData";
import { usePersonSelectImportController } from "@/components/person-select/admin/hooks/usePersonSelectImportController";
import { usePersonSelectProjectActions } from "@/components/person-select/admin/hooks/usePersonSelectProjectActions";
import { usePersonSelectRawMatchController } from "@/components/person-select/admin/hooks/usePersonSelectRawMatchController";
import { usePersonSelectReviewerActions } from "@/components/person-select/admin/hooks/usePersonSelectReviewerActions";
import styles from "@/components/person-select/PersonSelectAdmin.module.css";
import { useDesktopWindowMode, useDesktopWindowRoute } from "@/lib/desktopWindowContext";
import { emitShellSelection } from "@/lib/olivia/desktop/shellSelection";
import { useOliviaDesktopStore } from "@/lib/store/useOliviaDesktopStore";
import { buildPersonSelectAdminPresentation } from "@/lib/person-select/adminPresentation";
import { buildPersonSelectGallerySetup } from "@/lib/person-select/gallerySetup";
import { PHOTO_PROJECTS_LABEL } from "@/lib/person-select/types";
import { consumePhotoRetouchReturn } from "@/lib/photo-retouch/handoff";
import type { PersonSelectImportLayout } from "@/lib/person-select/localImport";
import type { SelectionMediaUrls, SelectionMediaVariant } from "@/lib/select-gallery/mediaLoading";
import type { PersonSelectAdminImage } from "@/lib/person-select/adminData";

type Layout = PersonSelectImportLayout;
const PersonSelectGalleryFolderUpload = dynamic(() => import("@/components/person-select/admin/PersonSelectGalleryFolderUpload")
  .then((module) => module.PersonSelectGalleryFolderUpload), {
  loading: () => <p className={styles.summary} role="status">폴더 업로드를 불러오는 중이에요.</p>,
});

export default function PersonSelectDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const desktopWindowMode = useDesktopWindowMode();
  const windowRoute = useDesktopWindowRoute();
  const routePath = windowRoute.routeHref ? new URL(windowRoute.routeHref, "https://olivia.local").pathname : "";
  const routeId = routePath.match(/^\/person-select\/([^/]+)\/?$/)?.[1];
  const id = routeId || params.id;
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pinListOpen, setPinListOpen] = useState(false);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [syncDialogOpen, setSyncDialogOpen] = useState(false);
  const navigate = (href: string) => windowRoute.navigate ? windowRoute.navigate(href, PHOTO_PROJECTS_LABEL) : router.push(href);
  const {
    data,
    setData,
    load,
    assignments,
    setAssignments,
    selectedReviewerId,
    setSelectedReviewerId,
  } = usePersonSelectAdminData({ eventId: id, onError: setError });
  const marks = usePersonSelectAdminMarks({ eventId: id, data, load, onMessage: setError });

  const loadImageUrls = useCallback(async (imageIds: string[], options?: { variant: SelectionMediaVariant }) => {
    const response = await fetch(`/api/person-select/${id}/images`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ imageIds, variant: options?.variant }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.ok) throw new Error(body.error || "사진 주소를 불러오지 못했습니다.");
    return body.images as Record<string, SelectionMediaUrls>;
  }, [id]);
  const loadImages = useCallback(async (scope: { kind: "all" | "person" | "group"; ownerId?: string; groupLabel?: string }) => {
    const params = new URLSearchParams({ scope: scope.kind });
    if (scope.ownerId) params.set("ownerId", scope.ownerId);
    if (scope.groupLabel) params.set("groupLabel", scope.groupLabel);
    const response = await fetch(`/api/person-select/${id}/images?${params.toString()}`, { cache: "no-store" });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.ok || !Array.isArray(body.images)) throw new Error(body.error || "사진 목록을 불러오지 못했습니다.");
    return body.images as PersonSelectAdminImage[];
  }, [id]);

  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const presentation = useMemo(() => data ? buildPersonSelectAdminPresentation({ data, layout, selectedReviewerId, selectedPersonId: selectedId, origin }) : null, [data, layout, origin, selectedId, selectedReviewerId]);
  const gallerySetup = useMemo(() => data?.event.delivery_mode === "gallery" ? buildPersonSelectGallerySetup(data) : null, [data]);
  const deliveryMode = data?.event.id === id ? data.event.delivery_mode ?? "review" : undefined;
  useEffect(() => {
    emitShellSelection({ clear: true, sourceAppId: "person-select", sourceWindowId: "person-select" });
    return () => emitShellSelection({ clear: true, sourceAppId: "person-select", sourceWindowId: "person-select" });
  }, []);
  useEffect(() => {
    if (!desktopWindowMode || !deliveryMode) return;
    const { windows, updateWindowContext } = useOliviaDesktopStore.getState();
    const previousContext = windows["person-select"]?.context;
    const previousResourceType = previousContext?.resourceType === "person-select-gallery" ? undefined : previousContext?.resourceType;
    if (deliveryMode !== "gallery") {
      if (previousContext?.resourceType === "person-select-gallery") {
        updateWindowContext("person-select", { ...previousContext, resourceType: previousResourceType });
      }
      return;
    }
    updateWindowContext("person-select", { ...previousContext, resourceType: "person-select-gallery" });
    return () => {
      const current = useOliviaDesktopStore.getState().windows["person-select"]?.context;
      if (current?.resourceType === "person-select-gallery") {
        updateWindowContext("person-select", { ...current, resourceType: previousResourceType });
      }
    };
  }, [deliveryMode, desktopWindowMode, id]);

  const isShared = presentation?.isShared ?? false;
  const currentLayout: Layout = presentation?.currentLayout ?? layout ?? "person-folders";
  const importController = usePersonSelectImportController({ eventId: id, projectTitle: data?.event.title ?? "", layout: currentLayout, isShared, deliveryMode: data?.event.delivery_mode, load, onOriginalImportComplete: () => undefined, setMessage: setError });
  const routeSearch = windowRoute.routeHref
    ? new URL(windowRoute.routeHref, "https://olivia.local").searchParams
    : typeof window !== "undefined" ? new URLSearchParams(window.location.search) : new URLSearchParams();
  const retouchReturnId = routeSearch.get("retouch") || "";
  const initialAdminModal = routeSearch.get("panel") === "upload" || retouchReturnId ? "upload" as const : null;
  useEffect(() => {
    if (!retouchReturnId || typeof window === "undefined") return;
    const returned = consumePhotoRetouchReturn(window.sessionStorage, retouchReturnId);
    if (!returned) return;
    importController.setPath(returned.outputPath);
    importController.setUploadKind("delivery");
    importController.setSourceMode("remote");
    setError(`색 맞춤 결과 폴더로 바꿨어요: ${returned.outputPath}`);
  }, [importController, retouchReturnId]);
  const reviewerActions = usePersonSelectReviewerActions({ eventId: id, isShared, load, setSelectedReviewerId, setMessage: setError });
  const {
    rawDialogOpen, setRawDialogOpen, rawPanelOpen, setRawPanelOpen, openRawPanel, rawPanelScope, rawPickedCount,
    changeRawPanelSource, trackRawCopy, rawSource, changeRawSource,
    rawLabelNames, setRawLabelNames, rawReviewerScope, setRawReviewerScope, rawPreview,
    rawBusy, rawDisabledReason, rawDisabled, rawPathPlan, displayedRawResult, rawResult,
    openRawMatchDialog, startRawMatch, rawConnection, rawRunError,
  } = usePersonSelectRawMatchController({
    eventId: id, data: marks.data, isShared, load, saveMarks: marks.flush, setMessage: setError,
    onLinked: (path) => setData((current) => current?.event.id === id
      ? { ...current, event: { ...current.event, source_relative_path: path } }
      : current),
  });
  const closeRawPanel = useCallback(() => setRawPanelOpen(false), [setRawPanelOpen]);
  const { workerOnline } = rawConnection;
  const { pickerOpen, setPickerOpen, changeDeliveryOwner, selectRemotePath } = importController;
  const {
    deleteOpen, setDeleteOpen, deleteConfirmTitle, setDeleteConfirmTitle, deleting,
    saveGroups, saveSettings, openDeleteDialog, deleteProject,
  } = usePersonSelectProjectActions({ eventId: id, data, assignments, load, navigate, setMessage: setError });

  if (!data || !presentation) return <main className={styles.shell}><div className={styles.loading}>{error || "행사를 불러오는 중이에요"}</div></main>;

  const { sharedReviewers, loginGuide, publicPath, notice } = presentation;
  const rawStatus = displayedRawResult ? <>
    <RawMatchResult result={displayedRawResult} at={rawResult ? null : data.event.raw_matched_at ?? null} busy={rawBusy} onClear={() => void startRawMatch(true)} onRetry={openRawMatchDialog} />
  </> : null;
  const uploadPanel = <PersonSelectUploadPanel eventId={id} controller={importController} currentLayout={currentLayout} onLayoutChange={setLayout} isShared={isShared} deliveryMode={data.event.delivery_mode} workerOnline={workerOnline} people={data.people} sourceRelativePath={data.event.source_relative_path} />;
  const galleryUploadPanel = gallerySetup && data.event.staff_label_value !== undefined
    ? <>
      <PersonSelectGalleryFolderUpload eventId={id} eventSlug={data.event.slug} onUploaded={load} />
      <PersonSelectGalleryPhotoAssignments eventId={id} people={data.people} unassigned={data.galleryUnassignedPhotos} onReload={load} />
    </>
    : uploadPanel;
  const openPinList = () => setPinListOpen(true);
  const renderSettingsPanel = (galleryDrawer?: GallerySettingsDrawer) => <>
    <PersonSelectSettingsPanel data={data} onDataChange={setData} gallerySetup={gallerySetup} galleryUploadPanel={galleryUploadPanel}
      galleryDrawer={galleryDrawer} onOpenPinList={openPinList} reviewerActions={reviewerActions} publicPath={publicPath} loginGuide={loginGuide}
      notice={notice} onSave={saveSettings} onReload={load} onDelete={openDeleteDialog} />
    {!gallerySetup && data.groups.length ? <section className={styles.uploadCard} style={{ marginTop: 16 }}><h2>담임 반 연결</h2><p className={styles.summary}>반 사진을 담당 고객에게 연결합니다.</p><div className={styles.groupRows}>{data.groups.map((group) => <div className={styles.groupRow} key={group.label}><strong>{group.label}</strong><select className={styles.select} value={assignments[group.label] || ""} onChange={(event) => setAssignments({ ...assignments, [group.label]: event.target.value })}><option value="">미연결</option>{data.people.map((person) => <option key={person.id} value={person.id}>{person.display_name}</option>)}</select><span>{group.image_count}장</span></div>)}</div><div className={styles.formActions}><button className={styles.secondary} onClick={() => void saveGroups()}>담임 반 연결 저장</button></div></section> : null}
  </>;

  return <main className={`${styles.shell} ${styles.bridgeShell}`} data-embedded={desktopWindowMode ? "true" : undefined} data-gallery={Boolean(gallerySetup)}>
    {(error || data.sync?.recent_failure_count) ? <div className={styles.bridgeNoticeStack}>
      {error ? <div className={styles.warning}>{error}</div> : null}
      {data.sync?.recent_failure_count ? <div className={styles.warning} role="alert">최근 고객 저장 실패 {data.sync.recent_failure_count}건이 있습니다. 동기화 확인에서 검토해 주세요.</div> : null}
    </div> : null}
    <PersonSelectAdminBridgeWorkspace
        eventId={id} data={marks.data ?? data} onMarksChange={marks.apply} covered={rawPanelOpen} selectedPersonId={selectedId} selectedReviewerId={selectedReviewerId}
        rawBusy={rawBusy} rawDisabled={rawDisabled} rawDisabledReason={rawDisabledReason} rawStatus={rawStatus}
        uploadPanel={uploadPanel} renderSettingsPanel={renderSettingsPanel} gallerySetup={gallerySetup}
        loadImages={loadImages} loadImageUrls={loadImageUrls} onPersonSelect={setSelectedId} onReviewerSelect={setSelectedReviewerId}
        onRawOpen={(mode, pickedPaths) => { if (mode === "mark") openRawMatchDialog(); else openRawPanel(pickedPaths); }} onReload={load} onMessage={setError}
        onOpenPinList={openPinList} onOpenSync={() => setSyncDialogOpen(true)} onCopyNotice={() => void navigator.clipboard.writeText(notice)}
        onDeliveryAction={changeDeliveryOwner}
        onDeliveryDrop={async (fileNames) => {
          if (data.event.delivery_mode === "gallery") {
            setError("갤러리 설정의 사진 올리기 단계에서 행사 폴더를 선택해 주세요.");
            return;
          }
          importController.setUploadKind("delivery"); importController.setSourceMode("remote");
          if (workerOnline !== true) { setError("Mac Studio가 꺼져 있어요. 켠 뒤 다시 시도해 주세요."); return; }
          if (!importController.path) { setError(`${fileNames.length}개 파일을 놓았습니다. 먼저 Mac Studio 보정본 폴더를 연결해 주세요.`); setPickerOpen(true); return; }
          setError(`${fileNames.length}개 파일을 확인합니다. 연결된 보정본 폴더 전체에서 자동 매칭합니다.`);
          await importController.startDeliveryImport();
        }}
        onOffersOpenChange={async (open) => { setData((current) => current && { ...current, event: { ...current.event, offers_open: open } }); await saveSettings({ offers_open: open }); }}
        initialModal={initialAdminModal}
        onBack={() => navigate("/person-select")}
    />
    {rawPanelOpen ? <ProjectRawMatchPanel key={id} title={data.event.title} sourcePath={data.event.source_relative_path || null}
      scope={rawPanelScope} pickedCount={rawPickedCount} reviewers={isShared ? sharedReviewers.filter((reviewer) => reviewer.active) : []}
      reviewerScope={rawReviewerScope} onSourceChange={changeRawPanelSource} onReviewerScopeChange={setRawReviewerScope}
      onTransferQueued={trackRawCopy} onClose={closeRawPanel} /> : null}
    {rawDialogOpen && rawConnection.picker ? <PhotoSourcePicker
      targetWorker="jake-macstudio-01" sourceScope="person-select" purpose="nas-link"
      rootLabel="Mac Studio" initialPath={rawConnection.picker.previousPath ?? undefined}
      folderHint={isShared
        ? "프로젝트에 올린 JPG 원본이 있는 폴더를 선택하세요. 사진은 다시 올리지 않습니다."
        : "고객별 폴더가 모두 들어 있는 JPG 원본 폴더를 선택하세요. 사진은 다시 올리지 않습니다."}
      onCancel={rawConnection.closePicker} onSelectRemote={({ path }) => void rawConnection.connect(path)}
    /> : rawDialogOpen ? <RawMatchDialog
      source={rawSource} onSourceChange={changeRawSource}
      labelNames={rawLabelNames} onLabelNamesChange={setRawLabelNames} isShared={isShared}
      reviewerScope={rawReviewerScope} onReviewerScopeChange={setRawReviewerScope}
      reviewers={sharedReviewers.filter((reviewer) => reviewer.active)} customerScope={rawPreview.customerScope}
      selectedCount={rawPreview.targets.length} submittedCount={rawPreview.submittedSelectedCount}
      currentCount={rawPreview.currentUnsubmittedCount} pathPlan={rawPathPlan} busy={rawBusy}
      connection={rawConnection} runError={rawRunError}
      onClose={() => setRawDialogOpen(false)} onRun={() => void startRawMatch()}
    /> : null}
    {pickerOpen ? <PhotoSourcePicker targetWorker="jake-macstudio-01" sourceScope="person-select" onCancel={() => setPickerOpen(false)} onSelectRemote={(selection) => selectRemotePath(selection.path)} /> : null}
    {pinListOpen ? <PinListDialog eventId={id} onClose={() => setPinListOpen(false)} onUpdated={load} /> : null}
    {syncDialogOpen ? <SelectionSyncDialog eventTitle={data.event.title} reviewers={data.shared?.reviewers ?? []} people={data.people} recentFailureCount={data.sync?.recent_failure_count ?? 0} recentFailures={data.sync?.recent_failures ?? []} onClose={() => setSyncDialogOpen(false)} onRefresh={() => void load()} /> : null}
    {deleteOpen ? <div className={styles.modalBackdrop} onClick={() => { if (!deleting) setDeleteOpen(false); }}>
      <section className={`${styles.pinDialog} ${styles.deleteDialog}`} role="dialog" aria-modal="true" aria-labelledby="delete-project-title" onClick={(event) => event.stopPropagation()}>
        <div className={styles.modalTop}><div><p className={styles.eyebrow}>되돌릴 수 없는 작업</p><h2 id="delete-project-title">프로젝트 삭제</h2><p>사진, 참가자, 선택·주문·제출 기록과 업로드한 미리보기 파일을 함께 삭제합니다.</p></div><button type="button" className={styles.weak} aria-label="닫기" disabled={deleting} onClick={() => setDeleteOpen(false)}><X size={20} /></button></div>
        <div className={styles.warning} role="alert">삭제하려면 프로젝트명 <strong>{data.event.title}</strong>을 아래에 정확히 입력해 주세요. 업로드 중인 프로젝트는 삭제할 수 없습니다.</div>
        <div className={styles.field}><label htmlFor="delete-project-confirm">프로젝트명 확인</label><input id="delete-project-confirm" className={styles.input} autoFocus value={deleteConfirmTitle} disabled={deleting} onChange={(event) => setDeleteConfirmTitle(event.target.value)} autoComplete="off" /></div>
        <div className={styles.modalActions}><button type="button" className={styles.secondary} disabled={deleting} onClick={() => setDeleteOpen(false)}>취소</button><button type="button" className={styles.dangerSolid} disabled={deleting || deleteConfirmTitle.trim() !== data.event.title} onClick={() => void deleteProject()}>{deleting ? "삭제 중" : "영구 삭제"}</button></div>
      </section>
    </div> : null}
  </main>;
}

