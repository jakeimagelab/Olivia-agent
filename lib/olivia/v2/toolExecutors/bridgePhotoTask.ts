import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { BridgePhotoTask, BridgePhotoTaskKind } from "@/lib/olivia/capabilities/photoTaskKeywords";
import type { OliviaUiAction } from "@/lib/olivia/agent/actionTypes";
import { resolveNasPhotoDepartment } from "@/lib/photo-classifier/departmentServerResolver";
import { buildRemotePhotoSortPayload } from "@/lib/photo-classifier/remotePhotoSortRequest";
import { createRemotePhotoSortJob } from "@/lib/photo-classifier/remotePhotoSort";
import { enqueueSavedBridgeRawCopy } from "@/lib/photo-bridge/node/savedRawCopy";
import { BRIDGE_STANDALONE_TOOL_TITLES, bridgePhotoToolHref } from "@/lib/photo-bridge/photoToolLink";
import type { BridgeChatJob, BridgeChatTaskHandoff } from "@/lib/photo-bridge/chatPhotoTask";
import { isPhotoAutomationAvailable } from "@/lib/photo-storage/photoAutomation";
import { readExistingPhotoProject, startNasBackupClassification, startPhotoSourcePreparation } from "@/lib/photo-storage/nasClassifyHandoff";
import { photoFolderSubject } from "@/lib/photo-storage/shootingProgress";
import { PHOTO_PROJECT_STATUSES } from "@/lib/photo-storage/types";
import { internalFetcher } from "./http";
import { bridgeNasFolderSource, type ResolvedBridgePhotoFolder } from "./bridgePhotoFolders";
import { scopedBridgeSelection, type BridgePhotoScope } from "./bridgePhotoScope";

export const bridgePhotoTaskTitles: Record<BridgePhotoTaskKind, string> = {
  ...BRIDGE_STANDALONE_TOOL_TITLES, "classification-review": "분류 검토",
};

export const BRIDGE_TASK_HELP: Record<BridgePhotoTaskKind, string> = {
  "jpg-prep": "촬영 폴더의 JPG를 JPG전체에 모읍니다. ‘1201 벨라비타 JPG 정리해’처럼 말해 주세요.",
  "raw-match": "파일명과 촬영시각이 모두 맞는 RAW를 찾아 Selected_RAW에 복사합니다. ‘별 5 이상 RAW 매칭해’처럼 요청할 수 있습니다.",
  classification: "JPG를 촬영 장면별로 분류합니다. ‘연출만 분류해’ 또는 ‘프로필만 분류해’로 범위를 정할 수 있습니다.",
  "classification-review": "‘씬 결과 보여줘’라고 하면 Bridge에서 해당 폴더의 분류 검토를 엽니다.",
  resize: "‘긴 변 3000px 품질 90으로 리사이즈해’처럼 요청할 수 있습니다. 기본값은 4000px, 품질 95입니다.",
  rename: "‘이름 서울온안과_001부터 바꿔’처럼 요청하고 대상과 이름을 확인하면 변경합니다.",
  tcut: "‘티컷 정리해’라고 하면 선택한 사진으로 T컷 정리 창을 엽니다.",
  retouch: "‘고른 사진 보정하자’라고 하면 그 사진으로 보정 창을 엽니다.",
  "gallery-send": "‘고른 사진 고객 셀렉 갤러리로 보내’라고 하면 연결 고객 또는 선택한 고객의 갤러리를 준비합니다.",
  "customer-import": "‘고객이 고른 거 불러와’라고 하면 선택 결과를 Bridge에서 확인하고 반영할 수 있습니다.",
};

export type BridgePhotoRun = { message?: string; action?: OliviaUiAction; job?: BridgeChatJob };

function localFolderKey(folder: ResolvedBridgePhotoFolder) {
  // A shared NAS selection can be opened anywhere. A local alias remains in the browser that granted it.
  return folder.localKey;
}

export function openBridgeTaskTool(request: BridgePhotoTask, scope: BridgePhotoScope, confirmWhole: boolean, prepareFirst = false): BridgePhotoRun {
  const { folder, paths, sizes, count } = scope;
  const task = request.task;
  const id = randomUUID();
  const localKey = localFolderKey(folder);
  const chat: BridgeChatTaskHandoff = {
    id, task, folderKey: folder.key, filter: request.filter, options: request.options,
    selectedPaths: scope.needsLocalMarks ? undefined : paths, sizes, count,
    ...(scope.needsLocalMarks ? { localMarks: true } : {}),
    ...(confirmWhole ? { confirmWhole: true } : {}),
    ...(prepareFirst ? { prepareFirst: true } : {}),
    clientId: folder.clientId, workflowRunId: folder.workflowRunId, nasPath: folder.nasPath, localKey,
    updatedAt: folder.row?.updated_at, sourceTool: folder.sourceTool,
  };
  const bridgeView = task === "classification-review";
  const href = bridgeView
    ? `/olivia-bridge?${new URLSearchParams({ ...(folder.nasPath && !localKey ? { remoteFolder: folder.nasPath } : {}), chat: id })}`
    : bridgePhotoToolHref(task, {
      folderKey: folder.key, selectionId: folder.row?.id, localKey, wholeFolder: scope.whole, chat: id,
      ...(task === "jpg-prep" ? { run: id } : {}),
    });
  return {
    action: { type: "OPEN_FEATURE", href, bridgeChatTask: chat, ...(task === "jpg-prep" ? { authorizeLocalJpgPrep: true } : {}) },
    job: { kind: "local", id, task, count, label: bridgePhotoTaskTitles[task] },
  };
}

const sortedStatuses = new Set<string>(PHOTO_PROJECT_STATUSES.slice(PHOTO_PROJECT_STATUSES.indexOf("MERGE_COMPLETED")));

export async function bridgePhotoClassificationState(db: SupabaseClient, folder: ResolvedBridgePhotoFolder) {
  if (folder.localPath) return {
    prepared: /(?:^|\/)jpg\s*전체(?:\/|$)/iu.test(folder.localPath)
      || Boolean(folder.row?.selected_files.length && folder.row.selected_files.every((file) => /^jpg\s*전체\//iu.test(file))),
    existing: null,
  };
  if (!folder.projectPath) return { prepared: false, existing: null };
  const existing = await readExistingPhotoProject(db, folder.projectPath);
  if (existing && (existing.work_relative_path || sortedStatuses.has(existing.status) && !["MERGE_FAILED", "DEFERRED"].includes(existing.status))) return { prepared: true, existing };
  const { entries } = await bridgeNasFolderSource(folder.projectPath).listFolder(folder.projectPath, { foldersOnly: true });
  const prepared = entries.some((entry) => entry.kind === "directory" && /^jpg\s*전체$/iu.test(entry.name));
  return { prepared, existing };
}

export async function startBridgePhotoTask(
  db: SupabaseClient,
  request: BridgePhotoTask,
  scope: BridgePhotoScope,
  decisions: { whole: boolean; prepare: boolean },
): Promise<BridgePhotoRun> {
  const { folder, count } = scope;
  const { task } = request;
  const label = bridgePhotoTaskTitles[task];
  if (task === "raw-match" && !scope.needsLocalMarks && scope.paths?.length && scope.paths.every((path) => scope.sizes[path] > 0)) {
    const job = await enqueueSavedBridgeRawCopy(db, scopedBridgeSelection(scope, request), folder.localPath);
    return { message: "RAW 복사 작업을 등록했습니다.", job: { kind: "remote", id: job.id, label, task, count } };
  }
  if (task === "jpg-prep" && folder.nasPath && !folder.localPath) {
    const project = await startPhotoSourcePreparation(db, { folderName: folder.projectPath ?? folder.nasPath, jpgCount: count });
    return { message: "JPG 정리 작업을 등록했습니다.", job: { kind: "project", id: project.id, label, task, count } };
  }
  if (task === "classification" && folder.nasPath && !scope.needsLocalMarks && !folder.localPath) {
    const projectPath = folder.projectPath ?? folder.nasPath;
    const resolvedDepartment = await resolveNasPhotoDepartment(db, projectPath);
    if (resolvedDepartment.status !== "resolved") {
      throw new Error("분류 기준에 사용할 진료과를 확인하지 못했습니다. 고객 정보의 진료과를 확인해 주세요.");
    }
    if (!await isPhotoAutomationAvailable(db)) throw new Error("Mac Studio에서 자동 사진 분류가 꺼져 있습니다.");
    const only = request.options.classification ?? "all";
    // A scoped copy retains the original JPG paths even when the shoot has never been consolidated.
    if (scope.paths?.length) {
      const job = await createRemotePhotoSortJob({
        ...buildRemotePhotoSortPayload({
          sourceFolder: folder.nasPath, linkedPhotoPaths: scope.paths, department: resolvedDepartment.department,
          shootingMode: "field", studioGapMinutes: 3, fieldGapMinutes: 3.5,
          classificationUiMode: "ai-auto", fastAnalyzeMode: false, departmentLogicEnabled: true,
          aiNamingEnabled: true, qualityAnalysisEnabled: false, profileClassificationEnabled: true,
        }),
        only,
      }, { fetcher: internalFetcher });
      return { message: "고른 JPG의 사진 분류 작업을 등록했습니다.", job: { kind: "remote", id: job.id, label, task, count } };
    }
    const project = await startNasBackupClassification(db, {
      folderName: projectPath, department: resolvedDepartment.department, only,
      prepareFirst: true, jpgCount: count, approvedBy: "olivia-chat",
    });
    return { message: decisions.prepare ? "JPG 정리 후에 분류가 이어집니다." : "사진 분류 작업을 등록했습니다.", job: { kind: "project", id: project.id, label, task, count } };
  }
  return openBridgeTaskTool(request, scope, decisions.whole, decisions.prepare);
}

export async function bridgeGalleryCustomers(db: SupabaseClient, folder: ResolvedBridgePhotoFolder, name?: string) {
  const query = db.from("clients").select("id,hospital_name").is("archived_at", null).order("updated_at", { ascending: false });
  const subject = name || photoFolderSubject(folder.label.split(" / ").at(-1) ?? "").replace(/[,%_\\]/gu, " ").trim();
  const matches = subject ? await query.ilike("hospital_name", `%${subject}%`).limit(8) : null;
  if (matches?.error) throw matches.error;
  if (matches?.data?.length || name) return matches?.data ?? [];
  const { data, error } = await db.from("clients").select("id,hospital_name").is("archived_at", null).order("updated_at", { ascending: false }).limit(8);
  if (error) throw error;
  return data ?? [];
}

export async function bridgeGalleryLinkedCustomer(db: SupabaseClient, folder: ResolvedBridgePhotoFolder) {
  if (folder.clientId || !folder.nasPath) return folder.clientId;
  const project = await readExistingPhotoProject(db, folder.projectPath ?? folder.nasPath);
  const workflowRunId = folder.workflowRunId || project?.workflow_run_id;
  if (!workflowRunId) return;
  const { data, error } = await db.from("workflow_runs").select("client_id").eq("id", workflowRunId).maybeSingle();
  if (error) throw error;
  if (data?.client_id) folder.workflowRunId = workflowRunId;
  return data?.client_id as string | undefined;
}
