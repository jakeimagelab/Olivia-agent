import { RAW_DOWNLOAD_MARKS_CLEANUP_ACTION, normalizeRawDownloadMarksPath } from "@/lib/selectMatch/rawDownloadMarks";
import { normalizePersonSelectRequestPayload } from "./personSelectRequestPayload";
import { normalizePhotoBrowseRequestPayload } from "./photoBrowseRequestPayload";
import { normalizePhotoOperationRequestPayload } from "./photoOperationRequestPayload";
import { normalizePhotoColorRequestPayload } from "./photoColorRequestPayload";
import { normalizeRawMatchCopyRequestPayload } from "./rawMatchCopyRequestPayload";
import { normalizeBridgeRawCopyRequestPayload, normalizeBridgeRawMatchRequestPayload, normalizeCheckedBridgeRawCopyRequestPayload } from "./bridgeRawMatchRequestPayload";
import { BRIDGE_RAW_CHECKED_ACTION, BRIDGE_RAW_COPY_ACTION } from "@/lib/selectMatch/bridgeRawCopyTypes";
import { safeFileNames, safeProjectSubpath, type RemoteJobAction } from "./requestValidation";
import { FIRST_ROUND_JPG_ACTION, FIRST_ROUND_JPG_LIMIT, isFirstRoundJpgName } from "@/lib/photo-workspace/firstRoundJpg";
import { normalizePhotoXmpRatingWritePayload } from "./photoXmpRatingWriteRequestPayload";
import { normalizeVideoRequestPayload } from "./videoRequestPayload";
import { BRIDGE_FILE_ACTION } from "@/lib/photo-bridge/fileActions";
import { normalizeBridgeFileRequestPayload } from "./bridgeFileRequestPayload";

type RemoteJobPayload = Record<string, unknown>;

export function normalizeRemoteJobRequestPayload(
  action: RemoteJobAction,
  requested: RemoteJobPayload,
): RemoteJobPayload {
  if (action === RAW_DOWNLOAD_MARKS_CLEANUP_ACTION) return { outputDir: normalizeRawDownloadMarksPath(requested.outputDir) };
  if (action === BRIDGE_FILE_ACTION) return normalizeBridgeFileRequestPayload(requested);
  if (action === FIRST_ROUND_JPG_ACTION) {
    const names = safeFileNames(requested.reference_names, { required: true, max: FIRST_ROUND_JPG_LIMIT });
    if (!names || names.some((name) => name.length > 255 || !isFirstRoundJpgName(name))) throw new Error("1차작업본의 JPG 파일명을 확인해 주세요.");
    return { source_relative_path: safeProjectSubpath(requested.source_relative_path, ""), reference_names: names };
  }

  const photoBrowse = normalizePhotoBrowseRequestPayload(action, requested);
  if (photoBrowse !== null) return photoBrowse;

  const photoOperation = normalizePhotoOperationRequestPayload(action, requested);
  if (photoOperation !== null) return photoOperation;

  const photoColor = normalizePhotoColorRequestPayload(action, requested);
  if (photoColor !== null) return photoColor;

  if (action === "PHOTO_XMP_RATING_WRITE") return normalizePhotoXmpRatingWritePayload(requested);
  if (action === "PHOTO_RAW_MATCH_COPY") return normalizeRawMatchCopyRequestPayload(requested);
  if (action === "PHOTO_BRIDGE_RAW_MATCH") return normalizeBridgeRawMatchRequestPayload(requested);
  if (action === BRIDGE_RAW_COPY_ACTION) return normalizeBridgeRawCopyRequestPayload(requested);
  if (action === BRIDGE_RAW_CHECKED_ACTION) return normalizeCheckedBridgeRawCopyRequestPayload(requested);

  const video = normalizeVideoRequestPayload(action, requested);
  if (video !== null) return video;

  const personSelect = normalizePersonSelectRequestPayload(action, requested);
  if (personSelect !== null) return personSelect;

  return requested;
}
