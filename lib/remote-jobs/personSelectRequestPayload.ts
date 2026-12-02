import { normalizeRemoteNasRelativePath } from "@/lib/remote-nas/path";
import { parsePhotoEditRecipe, parsePhotoMeasurement } from "@/lib/photo-edit/recipeValidation";
import { isGalleryPersonalKind, isPersonSelectDeliveryKind } from "@/lib/person-select/gallery";
import {
  isRemoteJobUuid,
  safePersonSelectSourcePath,
  safeProjectSubpath,
  type RemoteJobAction,
} from "./requestValidation";

type RemoteJobPayload = Record<string, unknown>;

export function normalizeGalleryImportPayload(requested: RemoteJobPayload) {
  const { event_id, delivery_kind, source_file, person_id } = requested;
  if (!isRemoteJobUuid(event_id)) throw new Error("올바른 event_id가 필요합니다.");
  if (!isPersonSelectDeliveryKind(delivery_kind)) throw new Error("올릴 사진의 종류를 선택해 주세요.");
  const source_relative_path = safePersonSelectSourcePath(requested.source_relative_path);
  if (source_file === undefined && person_id === undefined) return { event_id, delivery_kind, source_relative_path };
  if (!isGalleryPersonalKind(delivery_kind) || !isRemoteJobUuid(person_id)) {
    throw new Error("개인 사진을 연결할 참석자를 선택해 주세요.");
  }
  const relativePath = safeProjectSubpath(source_file, "").normalize("NFC");
  if (relativePath.length > 2_000 || !/\.jpe?g$/iu.test(relativePath)) throw new Error("연결할 JPG 파일을 확인해 주세요.");
  return { event_id, delivery_kind, source_relative_path, source_file: relativePath, person_id };
}

function safeColorMatchRelativeFile(value: unknown, required = false): string | undefined {
  if (value === undefined || value === null || value === "") {
    if (required) throw new Error("색 맞춤 파일 경로가 필요합니다.");
    return undefined;
  }
  if (typeof value !== "string" || value.length > 1_000 || value.includes("\0") || value.startsWith("/") || value.split(/[\\/]/u).some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error("색 맞춤 파일 경로가 올바르지 않습니다.");
  }
  return value.replace(/\\/gu, "/").normalize("NFC");
}

function normalizeColorMatchPayload(requested: RemoteJobPayload): RemoteJobPayload {
  if (!isRemoteJobUuid(requested.event_id)) throw new Error("올바른 event_id가 필요합니다.");
  if (requested.brightness !== undefined && typeof requested.brightness !== "boolean") throw new Error("밝기 맞춤 설정이 올바르지 않습니다.");
  if (requested.skin_tone !== undefined && typeof requested.skin_tone !== "boolean") throw new Error("피부 톤 맞춤 설정이 올바르지 않습니다.");
  const targetMode = requested.target_mode === undefined ? "median" : requested.target_mode;
  if (targetMode !== "median" && targetMode !== "reference") throw new Error("색 맞춤 기준이 올바르지 않습니다.");
  const referenceFile = safeColorMatchRelativeFile(requested.reference_file, targetMode === "reference");
  return {
    event_id: requested.event_id,
    source_relative_path: safePersonSelectSourcePath(requested.source_relative_path),
    brightness: requested.brightness !== false,
    skin_tone: requested.skin_tone !== false,
    target_mode: targetMode,
    ...(referenceFile ? { reference_file: referenceFile } : {}),
  };
}

function normalizeColorRenderPayload(requested: RemoteJobPayload): RemoteJobPayload {
  if (!isRemoteJobUuid(requested.event_id)) throw new Error("올바른 event_id가 필요합니다.");
  const changes = requested.changes;
  if (!Array.isArray(changes) || changes.length > 500 || changes.some((entry) => !entry || typeof entry !== "object" || Array.isArray(entry))) {
    throw new Error("색 맞춤 저장 항목은 최대 500장이어야 합니다.");
  }
  const normalizedChanges = changes.map((entry) => {
    const item = entry as RemoteJobPayload;
    return { relativePath: safeColorMatchRelativeFile(item.relativePath, true)!, recipe: parsePhotoEditRecipe(item.recipe) };
  });
  const commonRecipe = requested.common_recipe === undefined ? undefined : parsePhotoEditRecipe(requested.common_recipe);
  const targetMeasurement = requested.target_measurement === undefined ? undefined : parsePhotoMeasurement(requested.target_measurement);
  if (!normalizedChanges.length && !commonRecipe) throw new Error("저장할 색 맞춤 변경값이 없습니다.");
  return {
    event_id: requested.event_id,
    output_relative_path: safePersonSelectSourcePath(requested.output_relative_path),
    changes: normalizedChanges,
    ...(commonRecipe ? { common_recipe: commonRecipe } : {}),
    ...(targetMeasurement ? { target_measurement: targetMeasurement } : {}),
  };
}

function normalizeImportPayload(requested: RemoteJobPayload): RemoteJobPayload {
  if (!isRemoteJobUuid(requested.event_id)) throw new Error("올바른 event_id가 필요합니다.");
  const sourceRelativePath = safePersonSelectSourcePath(requested.source_relative_path);

  if (requested.layout === "person-folders" || requested.layout === "project") {
    return {
      event_id: requested.event_id,
      source_relative_path: sourceRelativePath,
      layout: requested.layout,
    };
  }

  const mappings = requested.mappings;
  if (!Array.isArray(mappings) || mappings.length === 0 || mappings.some((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return true;
    const value = entry as Record<string, unknown>;
    return typeof value.folder !== "string"
      || typeof value.category !== "string"
      || !["person", "group"].includes(String(value.owner));
  })) {
    throw new Error("가져오기 항목 매핑이 올바르지 않습니다.");
  }

  return {
    event_id: requested.event_id,
    source_relative_path: sourceRelativePath,
    mappings,
  };
}

function normalizeRawMatchPayload(requested: RemoteJobPayload): RemoteJobPayload {
  if (!isRemoteJobUuid(requested.event_id)) throw new Error("올바른 event_id가 필요합니다.");

  const source = requested.source === undefined ? "submitted" : requested.source;
  const mode = requested.mode === undefined ? "copy" : requested.mode;
  if (source !== "submitted" && source !== "current") {
    throw new Error("워커 코드가 오래되었습니다. 최신화 후 다시 실행하세요.");
  }
  if (mode !== "copy" && mode !== "mark") {
    throw new Error("워커 코드가 오래되었습니다. 최신화 후 다시 실행하세요.");
  }

  const reviewerIds = requested.reviewerIds;
  if (
    reviewerIds !== undefined
    && (
      !Array.isArray(reviewerIds)
      || reviewerIds.length > 100
      || reviewerIds.some((reviewerId) => !isRemoteJobUuid(reviewerId))
    )
  ) {
    throw new Error("RAW 매칭 검토자 범위가 올바르지 않습니다.");
  }

  const clearMark = requested.clear_mark === true;
  if (clearMark && mode !== "mark") {
    throw new Error("로우 셀렉 지우기는 mark 모드에서만 실행할 수 있습니다.");
  }

  const labelNames = requested.labelNames;
  if (
    labelNames !== undefined
    && (
      !labelNames
      || typeof labelNames !== "object"
      || Array.isArray(labelNames)
      || ["6", "7", "8", "9"].some((key) => typeof (labelNames as RemoteJobPayload)[key] !== "string")
    )
  ) {
    throw new Error("로우 셀렉 컬러 라벨 설정이 올바르지 않습니다.");
  }

  return {
    event_id: requested.event_id,
    mode,
    source,
    ...(clearMark ? { clear_mark: true } : {}),
    ...(labelNames ? { labelNames } : {}),
    ...(Array.isArray(reviewerIds) && reviewerIds.length
      ? { reviewerIds: [...new Set(reviewerIds)] }
      : {}),
  };
}

function normalizeFolderPayload(requested: RemoteJobPayload): RemoteJobPayload {
  const remotePath = requested.remote_path;
  const root = requested.root;
  const foldersOnly = requested.folders_only;
  const includeFolderDates = requested.include_folder_dates;
  if (remotePath !== undefined && remotePath !== null && typeof remotePath !== "string") {
    throw new Error("폴더 경로가 올바르지 않습니다.");
  }
  if (root !== undefined && typeof root !== "boolean") throw new Error("root는 boolean이어야 합니다.");
  if (foldersOnly !== undefined && typeof foldersOnly !== "boolean") {
    throw new Error("folders_only는 boolean이어야 합니다.");
  }
  if (includeFolderDates !== undefined && typeof includeFolderDates !== "boolean") {
    throw new Error("include_folder_dates는 boolean이어야 합니다.");
  }
  const safePath = remotePath ? normalizeRemoteNasRelativePath(remotePath) : "";
  if (root === true && safePath) throw new Error("root와 remote_path를 동시에 지정할 수 없습니다.");
  return {
    ...(root === true || !safePath ? { root: true } : { remote_path: safePath }),
    ...(foldersOnly === true ? { folders_only: true } : {}),
    ...(includeFolderDates === true ? { include_folder_dates: true } : {}),
  };
}

/** Returns null for actions that are not part of the person-select worker pipeline. */
export function normalizePersonSelectRequestPayload(
  action: RemoteJobAction,
  requested: RemoteJobPayload,
): RemoteJobPayload | null {
  switch (action) {
    case "PERSON_SELECT_IMPORT":
      return normalizeImportPayload(requested);
    case "PERSON_SELECT_DELIVERY_IMPORT":
      if (!isRemoteJobUuid(requested.event_id)) throw new Error("올바른 event_id가 필요합니다.");
      return {
        event_id: requested.event_id,
        source_relative_path: safePersonSelectSourcePath(requested.source_relative_path),
      };
    case "PERSON_SELECT_GALLERY_IMPORT":
      return normalizeGalleryImportPayload(requested);
    case "PERSON_SELECT_DELIVERY_DOWNLOAD":
    case "PERSON_SELECT_GALLERY_DOWNLOAD": {
      if (!isRemoteJobUuid(requested.event_id)) throw new Error("올바른 event_id가 필요합니다.");
      if (requested.person_id !== undefined && !isRemoteJobUuid(requested.person_id)) throw new Error("올바른 person_id가 필요합니다.");
      if (typeof requested.scope_key !== "string" || requested.scope_key.length > 200) throw new Error("보정본 전달 범위가 올바르지 않습니다.");
      if (typeof requested.fingerprint !== "string" || !/^[0-9a-f]{32}$/iu.test(requested.fingerprint)) throw new Error("보정본 전달 버전이 올바르지 않습니다.");
      if (!Number.isInteger(requested.photo_count) || Number(requested.photo_count) < 1 || Number(requested.photo_count) > 5_000) throw new Error("보정본 장수가 올바르지 않습니다.");
      if (action === "PERSON_SELECT_GALLERY_DOWNLOAD") {
        const { gallery_scope, delivery_id, person_id } = requested;
        if ((gallery_scope === "mine") !== Boolean(person_id)
          || (gallery_scope !== "mine" && gallery_scope !== "group" && gallery_scope !== "staff")
          || (gallery_scope === "staff" && !delivery_id)
          || (delivery_id !== undefined && !isRemoteJobUuid(delivery_id))) {
          throw new Error("행사 사진 다운로드 범위가 올바르지 않습니다.");
        }
      }
      return {
        event_id: requested.event_id,
        ...(requested.person_id ? { person_id: requested.person_id } : {}),
        scope_key: requested.scope_key,
        fingerprint: requested.fingerprint,
        photo_count: requested.photo_count,
        ...(action === "PERSON_SELECT_GALLERY_DOWNLOAD" ? {
          gallery_scope: requested.gallery_scope,
          ...(requested.delivery_id ? { delivery_id: requested.delivery_id } : {}),
        } : {}),
      };
    }
    case "PERSON_SELECT_COLOR_MATCH":
      return normalizeColorMatchPayload(requested);
    case "PERSON_SELECT_COLOR_RENDER":
      return normalizeColorRenderPayload(requested);
    case "PERSON_SELECT_DELIVERY_PURGE":
      return {};
    case "PERSON_SELECT_RAW_MATCH":
      return normalizeRawMatchPayload(requested);
    case "PERSON_SELECT_LIST_FOLDER":
      return normalizeFolderPayload(requested);
    default:
      return null;
  }
}
